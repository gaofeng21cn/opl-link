import Foundation
import EventKit
@preconcurrency import CoreLocation
import LinkCore
import MapKit
import MediaPlayer
import HealthKit
#if canImport(AlarmKit)
import AlarmKit
#endif

enum PhoneCapabilityModule: String, CaseIterable, Identifiable, Sendable {
    case calendar, reminders, location, photos, music, health, alarms
    var id: String { rawValue }
    var title: String {
        switch self {
        case .calendar: "日历"
        case .reminders: "提醒事项"
        case .location: "位置与地图"
        case .photos: "照片"
        case .music: "音乐"
        case .health: "健康摘要"
        case .alarms: "一次性闹钟"
        }
    }
    var symbol: String {
        switch self {
        case .calendar: "calendar"
        case .reminders: "checklist"
        case .location: "location"
        case .photos: "photo"
        case .music: "music.note"
        case .health: "heart.text.square"
        case .alarms: "alarm"
        }
    }
    var detail: String {
        switch self {
        case .calendar: "查看忙闲或新建一个日程"
        case .reminders: "查看未完成事项或新建提醒"
        case .location: "读取当前位置或搜索地点"
        case .photos: "由你选择一张照片作为本次上下文"
        case .music: "查看正在播放或曲库摘要"
        case .health: "读取最近一天的健康摘要"
        case .alarms: "只创建 OPL Link 自己管理的一次性闹钟"
        }
    }
}

enum PhoneCapabilityAction: Sendable {
    case read
    case create(title: String, date: Date)
    case search(String)
}

struct PhoneCapabilityContext: Identifiable, Sendable, Equatable {
    let id = UUID()
    let module: PhoneCapabilityModule
    let formatted: FormattedPhoneCapability
    var text: String { formatted.blockText }
    let createdAt = Date()
}

enum PhoneCapabilityError: LocalizedError {
    case unavailable(String)
    case permissionDenied(String)
    case invalidInput(String)
    var errorDescription: String? {
        switch self {
        case .unavailable(let reason), .permissionDenied(let reason), .invalidInput(let reason): reason
        }
    }
}

@MainActor
final class PhoneCapabilityBroker: NSObject, CLLocationManagerDelegate {
    private let eventStore = EKEventStore()
    private let locationManager = CLLocationManager()
    private var locationContinuation: CheckedContinuation<CLLocation, Error>?

    override init() {
        super.init()
        locationManager.delegate = self
        locationManager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    func perform(_ module: PhoneCapabilityModule, action: PhoneCapabilityAction = .read) async throws -> PhoneCapabilityContext {
        let formatted: FormattedPhoneCapability
        switch module {
        case .calendar: formatted = try await calendar(action)
        case .reminders: formatted = try await reminders(action)
        case .location: formatted = try await location(action)
        case .photos: throw PhoneCapabilityError.unavailable("照片需要在消息面板中由你选择后添加。")
        case .music: formatted = try await music(action)
        case .health: formatted = try await health()
        case .alarms: formatted = try await alarm(action)
        }
        return PhoneCapabilityContext(module: module, formatted: formatted)
    }

    private func calendar(_ action: PhoneCapabilityAction) async throws -> FormattedPhoneCapability {
        let granted = try await eventStore.requestFullAccessToEvents()
        guard granted else { throw PhoneCapabilityError.permissionDenied("日历权限未开启，未读取任何日历内容。") }
        switch action {
        case .read:
            let start = Date(); let end = Calendar.current.date(byAdding: .day, value: 7, to: start) ?? start
            let events = eventStore.events(matching: eventStore.predicateForEvents(withStart: start, end: end, calendars: nil))
            let rows = events.sorted { $0.startDate < $1.startDate }.prefix(50).map {
                PhoneCapabilityFormatter.CalendarEventInput(
                    title: $0.title ?? "（无标题）",
                    start: $0.startDate,
                    end: $0.endDate,
                    isAllDay: $0.isAllDay
                )
            }
            return PhoneCapabilityFormatter.formatCalendarEvents(windowDays: 7, events: rows)
        case .create(let title, let date):
            guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw PhoneCapabilityError.invalidInput("日程标题不能为空。") }
            guard let calendar = eventStore.defaultCalendarForNewEvents else { throw PhoneCapabilityError.unavailable("没有可写入的默认日历。") }
            let endDate = date.addingTimeInterval(3600)
            let event = EKEvent(eventStore: eventStore); event.title = title; event.startDate = date; event.endDate = endDate; event.calendar = calendar
            try eventStore.save(event, span: .thisEvent)
            return PhoneCapabilityFormatter.formatCreatedCalendarEvent(title: title, start: date, end: endDate)
        case .search: throw PhoneCapabilityError.invalidInput("日历不接受搜索文本，请选择读取或新建。")
        }
    }

    private func reminders(_ action: PhoneCapabilityAction) async throws -> FormattedPhoneCapability {
        let granted = try await eventStore.requestFullAccessToReminders()
        guard granted else { throw PhoneCapabilityError.permissionDenied("提醒事项权限未开启，未读取任何事项。") }
        switch action {
        case .read:
            let predicate = eventStore.predicateForReminders(in: nil)
            let items = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<[EKReminder], Error>) in
                eventStore.fetchReminders(matching: predicate) { reminders in continuation.resume(returning: reminders ?? []) }
            }
            let rows = items.filter { !$0.isCompleted }.prefix(100).map { reminder in
                let dueDate = reminder.dueDateComponents.flatMap { Calendar.current.date(from: $0) }
                return PhoneCapabilityFormatter.ReminderInput(title: reminder.title ?? "（无标题）", dueDate: dueDate)
            }
            return PhoneCapabilityFormatter.formatReminders(items: rows)
        case .create(let title, let date):
            guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw PhoneCapabilityError.invalidInput("提醒标题不能为空。") }
            let reminder = EKReminder(eventStore: eventStore); reminder.title = title; reminder.dueDateComponents = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: date)
            reminder.calendar = eventStore.defaultCalendarForNewReminders() ?? eventStore.calendars(for: .reminder).first
            guard reminder.calendar != nil else { throw PhoneCapabilityError.unavailable("没有可写入的提醒列表。") }
            try eventStore.save(reminder, commit: true)
            return PhoneCapabilityFormatter.formatCreatedReminder(title: title, due: date)
        case .search: throw PhoneCapabilityError.invalidInput("提醒事项不接受搜索文本，请选择读取或新建。")
        }
    }

    private func location(_ action: PhoneCapabilityAction) async throws -> FormattedPhoneCapability {
        switch action {
        case .read:
            let current = try await currentLocation()
            let placemarks = try? await CLGeocoder().reverseGeocodeLocation(current)
            let place = placemarks?.first
            return PhoneCapabilityFormatter.formatCurrentLocation(
                latitude: current.coordinate.latitude,
                longitude: current.coordinate.longitude,
                address: formatPlacemarkAddress(place)
            )
        case .search(let query):
            guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw PhoneCapabilityError.invalidInput("地图搜索文本不能为空。") }
            let request = MKLocalSearch.Request(); request.naturalLanguageQuery = query
            let response = try await MKLocalSearch(request: request).start()
            let rows = response.mapItems.prefix(10).map { item in
                PhoneCapabilityFormatter.PlaceInput(
                    name: item.name ?? "（无名称）",
                    address: item.placemark.title,
                    latitude: item.placemark.coordinate.latitude,
                    longitude: item.placemark.coordinate.longitude
                )
            }
            return PhoneCapabilityFormatter.formatLocationSearch(query: query, places: rows)
        case .create: throw PhoneCapabilityError.invalidInput("位置能力只读，不创建系统数据。")
        }
    }

    private func formatPlacemarkAddress(_ place: CLPlacemark?) -> String? {
        guard let place else { return nil }
        var segments: [String] = []
        for raw in [place.administrativeArea, place.locality, place.subLocality, place.thoroughfare, place.name] {
            guard let clean = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !clean.isEmpty else { continue }
            if !segments.contains(clean) && !segments.contains(where: { $0.contains(clean) }) {
                segments.append(clean)
            }
        }
        return segments.isEmpty ? nil : segments.joined()
    }

    private func currentLocation() async throws -> CLLocation {
        guard CLLocationManager.locationServicesEnabled() else { throw PhoneCapabilityError.unavailable("系统定位服务已关闭。") }
        switch locationManager.authorizationStatus {
        case .notDetermined: locationManager.requestWhenInUseAuthorization()
        case .denied, .restricted: throw PhoneCapabilityError.permissionDenied("定位权限未开启。")
        default: break
        }
        return try await withCheckedThrowingContinuation { continuation in
            locationContinuation = continuation; locationManager.requestLocation()
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let location = locations.last else { return }
        Task { @MainActor [weak self] in self?.finishLocation(location) }
    }
    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor [weak self] in self?.failLocation(error) }
    }
    private func finishLocation(_ location: CLLocation) {
        guard let continuation = locationContinuation else { return }
        locationContinuation = nil; continuation.resume(returning: location)
    }
    private func failLocation(_ error: Error) {
        guard let continuation = locationContinuation else { return }
        locationContinuation = nil; continuation.resume(throwing: error)
    }

    private func music(_ action: PhoneCapabilityAction) async throws -> FormattedPhoneCapability {
        var authorized = MPMediaLibrary.authorizationStatus() == .authorized
        if !authorized { authorized = await requestMusicAccess() }
        guard authorized else { throw PhoneCapabilityError.permissionDenied("音乐资料库权限未开启。") }
        switch action {
        case .read:
            let player = MPMusicPlayerController.systemMusicPlayer
            let count = MPMediaQuery.songs().items?.count ?? 0
            return PhoneCapabilityFormatter.formatMusicSummary(
                nowPlayingTitle: player.nowPlayingItem?.title,
                nowPlayingArtist: player.nowPlayingItem?.artist,
                playbackStatus: formatPlaybackState(player.playbackState),
                librarySongCount: count
            )
        case .search(let query):
            let items = MPMediaQuery.songs().items?.filter { query.isEmpty || ($0.title ?? "").localizedCaseInsensitiveContains(query) }.prefix(20).map {
                PhoneCapabilityFormatter.MusicTrackInput(title: $0.title ?? "（无标题）", artist: $0.artist)
            } ?? []
            return PhoneCapabilityFormatter.formatMusicSearch(query: query, matches: items)
        case .create: throw PhoneCapabilityError.invalidInput("音乐能力不创建系统数据。")
        }
    }

    private func formatPlaybackState(_ state: MPMusicPlaybackState) -> String {
        switch state {
        case .playing: return "播放中"
        case .paused: return "已暂停"
        case .stopped: return "已停止"
        case .interrupted: return "已中断"
        case .seekingForward: return "快进中"
        case .seekingBackward: return "快退中"
        @unknown default: return "未知状态"
        }
    }

    private func requestMusicAccess() async -> Bool {
        await withCheckedContinuation { continuation in MPMediaLibrary.requestAuthorization { continuation.resume(returning: $0 == .authorized) } }
    }

    private func health() async throws -> FormattedPhoneCapability {
        guard HKHealthStore.isHealthDataAvailable() else { throw PhoneCapabilityError.unavailable("当前设备不支持健康摘要读取。") }
        let store = HKHealthStore()
        let identifiers: [(HKQuantityTypeIdentifier, String, HKUnit, HKStatisticsOptions)] = [
            (.stepCount, "steps", .count(), .cumulativeSum),
            (.distanceWalkingRunning, "walkingMeters", .meter(), .cumulativeSum),
            (.heartRate, "heartRate", HKUnit.count().unitDivided(by: .minute()), .discreteAverage)
        ]
        let types = Set(identifiers.compactMap { HKObjectType.quantityType(forIdentifier: $0.0) })
        try await store.requestAuthorization(toShare: [], read: types)
        let start = Calendar.current.date(byAdding: .day, value: -1, to: Date()) ?? Date().addingTimeInterval(-86400)
        var values: [String: Double] = [:]
        for (identifier, key, unit, option) in identifiers {
            guard let type = HKObjectType.quantityType(forIdentifier: identifier) else { continue }
            let value: Double? = try await withCheckedThrowingContinuation { continuation in
                let query = HKStatisticsQuery(quantityType: type, quantitySamplePredicate: HKQuery.predicateForSamples(withStart: start, end: Date(), options: .strictStartDate), options: option) { _, statistics, error in
                    if let error {
                        if (error as? HKError)?.code == .errorNoData {
                            continuation.resume(returning: nil)
                        } else {
                            continuation.resume(throwing: error)
                        }
                        return
                    }
                    let quantity = option == .discreteAverage ? statistics?.averageQuantity() : statistics?.sumQuantity()
                    continuation.resume(returning: quantity?.doubleValue(for: unit))
                }
                store.execute(query)
            }
            if let value {
                values[key] = value
            }
        }
        return PhoneCapabilityFormatter.formatHealthSummary(
            windowHours: 24,
            steps: values["steps"],
            walkingMeters: values["walkingMeters"],
            heartRate: values["heartRate"]
        )
    }

    private func alarm(_ action: PhoneCapabilityAction) async throws -> FormattedPhoneCapability {
        #if canImport(AlarmKit)
        guard #available(iOS 26.0, *) else { throw PhoneCapabilityError.unavailable("当前系统版本暂不支持一次性闹钟（需 iOS 26 及以上）。") }
        guard case .create(let title, let date) = action else { throw PhoneCapabilityError.invalidInput("闹钟需要标题和时间。") }
        let manager = AlarmManager.shared
        guard try await manager.requestAuthorization() == .authorized else { throw PhoneCapabilityError.permissionDenied("闹钟权限未开启。") }
        let id = UUID()
        let stopButton = AlarmButton(text: LocalizedStringResource(stringLiteral: "停止"), textColor: .white, systemImageName: "stop.fill")
        let alert = AlarmPresentation.Alert(title: LocalizedStringResource(stringLiteral: title), stopButton: stopButton)
        let presentation = AlarmPresentation(alert: alert)
        let attributes = AlarmAttributes<OPLAlarmMetadata>(presentation: presentation, metadata: OPLAlarmMetadata(source: "OPL Link"), tintColor: .blue)
        let configuration = AlarmManager.AlarmConfiguration<OPLAlarmMetadata>.alarm(schedule: .fixed(date), attributes: attributes)
        _ = try await manager.schedule(id: id, configuration: configuration)
        return PhoneCapabilityFormatter.formatCreatedAlarm(title: title, date: date)
        #else
        throw PhoneCapabilityError.unavailable("当前系统版本暂不支持一次性闹钟。")
        #endif
    }
}

#if canImport(AlarmKit)
@available(iOS 26.0, *)
private struct OPLAlarmMetadata: AlarmMetadata {
    let source: String
}
#endif
