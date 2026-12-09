import Foundation
import EventKit
@preconcurrency import CoreLocation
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
    let text: String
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
        let text: String
        switch module {
        case .calendar: text = try await calendar(action)
        case .reminders: text = try await reminders(action)
        case .location: text = try await location(action)
        case .photos: throw PhoneCapabilityError.unavailable("照片需要在消息面板中由你选择后添加。")
        case .music: text = try await music(action)
        case .health: text = try await health()
        case .alarms: text = try await alarm(action)
        }
        return PhoneCapabilityContext(module: module, text: text)
    }

    private func calendar(_ action: PhoneCapabilityAction) async throws -> String {
        let granted = try await eventStore.requestFullAccessToEvents()
        guard granted else { throw PhoneCapabilityError.permissionDenied("日历权限未开启，未读取任何日历内容。") }
        switch action {
        case .read:
            let start = Date(); let end = Calendar.current.date(byAdding: .day, value: 7, to: start) ?? start
            let events = eventStore.events(matching: eventStore.predicateForEvents(withStart: start, end: end, calendars: nil))
            let rows = events.sorted { $0.startDate < $1.startDate }.prefix(50).map {
                ["title": $0.title ?? "（无标题）", "start": ISO8601DateFormatter().string(from: $0.startDate), "end": ISO8601DateFormatter().string(from: $0.endDate), "allDay": $0.isAllDay]
            }
            return try json(module: "calendar", value: ["windowDays": 7, "events": rows])
        case .create(let title, let date):
            guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw PhoneCapabilityError.invalidInput("日程标题不能为空。") }
            guard let calendar = eventStore.defaultCalendarForNewEvents else { throw PhoneCapabilityError.unavailable("没有可写入的默认日历。") }
            let event = EKEvent(eventStore: eventStore); event.title = title; event.startDate = date; event.endDate = date.addingTimeInterval(3600); event.calendar = calendar
            try eventStore.save(event, span: .thisEvent)
            return try json(module: "calendar", value: ["created": true, "title": title, "start": ISO8601DateFormatter().string(from: date), "invitees": false])
        case .search: throw PhoneCapabilityError.invalidInput("日历不接受搜索文本，请选择读取或新建。")
        }
    }

    private func reminders(_ action: PhoneCapabilityAction) async throws -> String {
        let granted = try await eventStore.requestFullAccessToReminders()
        guard granted else { throw PhoneCapabilityError.permissionDenied("提醒事项权限未开启，未读取任何事项。") }
        switch action {
        case .read:
            let predicate = eventStore.predicateForReminders(in: nil)
            let items = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<[EKReminder], Error>) in
                eventStore.fetchReminders(matching: predicate) { reminders in continuation.resume(returning: reminders ?? []) }
            }
            let rows: [[String: Any]] = items.filter { !$0.isCompleted }.prefix(100).map {
                let due: Any = $0.dueDateComponents.map { String(describing: $0) } ?? NSNull()
                return ["title": $0.title ?? "（无标题）", "due": due]
            }
            return try json(module: "reminders", value: ["items": rows])
        case .create(let title, let date):
            guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw PhoneCapabilityError.invalidInput("提醒标题不能为空。") }
            let reminder = EKReminder(eventStore: eventStore); reminder.title = title; reminder.dueDateComponents = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: date)
            reminder.calendar = eventStore.defaultCalendarForNewReminders() ?? eventStore.calendars(for: .reminder).first
            guard reminder.calendar != nil else { throw PhoneCapabilityError.unavailable("没有可写入的提醒列表。") }
            try eventStore.save(reminder, commit: true)
            return try json(module: "reminders", value: ["created": true, "title": title, "due": ISO8601DateFormatter().string(from: date)])
        case .search: throw PhoneCapabilityError.invalidInput("提醒事项不接受搜索文本，请选择读取或新建。")
        }
    }

    private func location(_ action: PhoneCapabilityAction) async throws -> String {
        switch action {
        case .read:
            let current = try await currentLocation()
            let placemarks = try? await CLGeocoder().reverseGeocodeLocation(current)
            let place = placemarks?.first
            return try json(module: "location", value: ["latitude": current.coordinate.latitude, "longitude": current.coordinate.longitude, "address": place?.name ?? NSNull()])
        case .search(let query):
            guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw PhoneCapabilityError.invalidInput("地图搜索文本不能为空。") }
            let request = MKLocalSearch.Request(); request.naturalLanguageQuery = query
            let response = try await MKLocalSearch(request: request).start()
            let rows: [[String: Any]] = response.mapItems.prefix(10).map {
                let address: Any = $0.placemark.title ?? NSNull()
                return ["name": $0.name ?? "（无名称）", "address": address, "latitude": $0.placemark.coordinate.latitude, "longitude": $0.placemark.coordinate.longitude]
            }
            return try json(module: "location", value: ["query": query, "places": rows])
        case .create: throw PhoneCapabilityError.invalidInput("位置能力只读，不创建系统数据。")
        }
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

    private func music(_ action: PhoneCapabilityAction) async throws -> String {
        var authorized = MPMediaLibrary.authorizationStatus() == .authorized
        if !authorized { authorized = await requestMusicAccess() }
        guard authorized else { throw PhoneCapabilityError.permissionDenied("音乐资料库权限未开启。") }
        switch action {
        case .read:
            let player = MPMusicPlayerController.systemMusicPlayer
            let now: [String: Any] = ["title": player.nowPlayingItem?.title ?? NSNull(), "artist": player.nowPlayingItem?.artist ?? NSNull(), "playback": player.playbackState.rawValue]
            let count = MPMediaQuery.songs().items?.count ?? 0
            return try json(module: "music", value: ["nowPlaying": now, "librarySongCount": count])
        case .search(let query):
            let items: [[String: Any]] = MPMediaQuery.songs().items?.filter { query.isEmpty || ($0.title ?? "").localizedCaseInsensitiveContains(query) }.prefix(20).map {
                let artist: Any = $0.artist ?? NSNull()
                return ["title": $0.title ?? "（无标题）", "artist": artist]
            } ?? []
            return try json(module: "music", value: ["query": query, "matches": items])
        case .create: throw PhoneCapabilityError.invalidInput("音乐能力不创建系统数据。")
        }
    }

    private func requestMusicAccess() async -> Bool {
        await withCheckedContinuation { continuation in MPMediaLibrary.requestAuthorization { continuation.resume(returning: $0 == .authorized) } }
    }

    private func health() async throws -> String {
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
        var values: [String: Any] = ["windowHours": 24]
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
            values[key] = value.map { $0 } ?? NSNull()
        }
        return try json(module: "health", value: values)
    }

    private func alarm(_ action: PhoneCapabilityAction) async throws -> String {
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
        return try json(module: "alarms", value: ["created": true, "id": id.uuidString, "title": title, "date": ISO8601DateFormatter().string(from: date), "owner": "OPL Link"])
        #else
        throw PhoneCapabilityError.unavailable("当前系统版本暂不支持一次性闹钟。")
        #endif
    }

    private func json(module: String, value: [String: Any]) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: ["module": module, "value": value], options: [.sortedKeys])
        guard let text = String(data: data, encoding: .utf8) else { throw PhoneCapabilityError.unavailable("无法编码手机能力结果。") }
        return text
    }
}

#if canImport(AlarmKit)
@available(iOS 26.0, *)
private struct OPLAlarmMetadata: AlarmMetadata {
    let source: String
}
#endif
