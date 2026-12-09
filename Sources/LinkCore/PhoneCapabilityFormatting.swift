import Foundation

public struct FormattedPhoneCapability: Sendable, Equatable {
    public let module: String
    public let title: String
    public let summary: String
    public let lines: [String]

    public init(module: String, title: String, summary: String, lines: [String]) {
        self.module = module
        self.title = title
        self.summary = summary
        self.lines = lines
    }

    public var blockText: String {
        var rows = ["[手机能力：\(title)]", "摘要：\(summary)"]
        rows.append(contentsOf: lines.map { "- \($0)" })
        return rows.joined(separator: "\n") + "\n"
    }
}

public enum PhoneCapabilityFormatter {
    public struct CalendarEventInput: Sendable, Equatable {
        public let title: String
        public let start: Date
        public let end: Date
        public let isAllDay: Bool

        public init(title: String, start: Date, end: Date, isAllDay: Bool) {
            self.title = title
            self.start = start
            self.end = end
            self.isAllDay = isAllDay
        }
    }

    public struct ReminderInput: Sendable, Equatable {
        public let title: String
        public let dueDate: Date?

        public init(title: String, dueDate: Date?) {
            self.title = title
            self.dueDate = dueDate
        }
    }

    public struct PlaceInput: Sendable, Equatable {
        public let name: String
        public let address: String?
        public let latitude: Double
        public let longitude: Double

        public init(name: String, address: String?, latitude: Double, longitude: Double) {
            self.name = name
            self.address = address
            self.latitude = latitude
            self.longitude = longitude
        }
    }

    public struct MusicTrackInput: Sendable, Equatable {
        public let title: String
        public let artist: String?

        public init(title: String, artist: String?) {
            self.title = title
            self.artist = artist
        }
    }

    private static let maxListedItems = 20

    public static func formatCalendarEvents(
        windowDays: Int,
        events: [CalendarEventInput],
        timeZone: TimeZone = .current
    ) -> FormattedPhoneCapability {
        guard !events.isEmpty else {
            return FormattedPhoneCapability(
                module: "calendar",
                title: "日历",
                summary: "未来 \(windowDays) 天暂无日程",
                lines: ["未来 \(windowDays) 天内无安排日程"]
            )
        }
        let sorted = events.sorted { $0.start < $1.start }
        let first = sorted[0]
        let firstTitle = nonEmpty(first.title, fallback: "（无标题日程）")
        let firstWhen = formatEventRange(first.start, end: first.end, isAllDay: first.isAllDay, timeZone: timeZone)
        var lines = sorted.prefix(maxListedItems).map { event -> String in
            let name = nonEmpty(event.title, fallback: "（无标题日程）")
            let when = formatEventRange(event.start, end: event.end, isAllDay: event.isAllDay, timeZone: timeZone)
            return "\(name)（\(when)）"
        }
        if sorted.count > maxListedItems {
            lines.append("另有 \(sorted.count - maxListedItems) 个日程")
        }
        return FormattedPhoneCapability(
            module: "calendar",
            title: "日历",
            summary: "未来 \(windowDays) 天共 \(sorted.count) 个日程（最近：\(firstTitle) · \(firstWhen)）",
            lines: lines
        )
    }

    public static func formatCreatedCalendarEvent(
        title: String,
        start: Date,
        end: Date,
        timeZone: TimeZone = .current
    ) -> FormattedPhoneCapability {
        let cleanTitle = nonEmpty(title, fallback: "（无标题日程）")
        let when = formatEventRange(start, end: end, isAllDay: false, timeZone: timeZone)
        return FormattedPhoneCapability(
            module: "calendar",
            title: "日历",
            summary: "已创建日程「\(cleanTitle)」",
            lines: [
                "标题：\(cleanTitle)",
                "时间：\(when)",
                "受邀人：无"
            ]
        )
    }

    public static func formatReminders(
        items: [ReminderInput],
        timeZone: TimeZone = .current
    ) -> FormattedPhoneCapability {
        guard !items.isEmpty else {
            return FormattedPhoneCapability(
                module: "reminders",
                title: "提醒事项",
                summary: "暂无未完成提醒",
                lines: ["当前没有未完成提醒事项"]
            )
        }
        let firstTitle = nonEmpty(items[0].title, fallback: "（无标题提醒）")
        var lines = items.prefix(maxListedItems).map { item -> String in
            let name = nonEmpty(item.title, fallback: "（无标题提醒）")
            if let dueDate = item.dueDate {
                return "\(name)（截止 \(formatDateTime(dueDate, timeZone: timeZone))）"
            }
            return name
        }
        if items.count > maxListedItems {
            lines.append("另有 \(items.count - maxListedItems) 项未完成提醒")
        }
        return FormattedPhoneCapability(
            module: "reminders",
            title: "提醒事项",
            summary: "共 \(items.count) 项未完成提醒（首项：\(firstTitle)）",
            lines: lines
        )
    }

    public static func formatCreatedReminder(
        title: String,
        due: Date,
        timeZone: TimeZone = .current
    ) -> FormattedPhoneCapability {
        let cleanTitle = nonEmpty(title, fallback: "（无标题提醒）")
        return FormattedPhoneCapability(
            module: "reminders",
            title: "提醒事项",
            summary: "已新建提醒「\(cleanTitle)」",
            lines: [
                "标题：\(cleanTitle)",
                "截止时间：\(formatDateTime(due, timeZone: timeZone))"
            ]
        )
    }

    public static func formatCurrentLocation(
        latitude: Double,
        longitude: Double,
        address: String?
    ) -> FormattedPhoneCapability {
        let cleanAddress = trimmed(address)
        let coordText = formatCoordinate(latitude: latitude, longitude: longitude)
        var lines: [String] = []
        if let cleanAddress {
            lines.append("地点：\(cleanAddress)")
        }
        lines.append("坐标：\(coordText)")
        return FormattedPhoneCapability(
            module: "location",
            title: "位置与地图",
            summary: cleanAddress ?? "当前坐标 \(coordText)",
            lines: lines
        )
    }

    public static func formatLocationSearch(
        query: String,
        places: [PlaceInput]
    ) -> FormattedPhoneCapability {
        let cleanQuery = nonEmpty(query, fallback: "附近地点")
        guard !places.isEmpty else {
            return FormattedPhoneCapability(
                module: "location",
                title: "位置与地图",
                summary: "未找到与「\(cleanQuery)」相关的地点",
                lines: ["搜索词：\(cleanQuery)", "匹配结果：0 处"]
            )
        }
        let firstName = nonEmpty(places[0].name, fallback: "（未命名地点）")
        let lines = places.prefix(10).map { place -> String in
            let name = nonEmpty(place.name, fallback: "（未命名地点）")
            let coord = formatCoordinate(latitude: place.latitude, longitude: place.longitude)
            if let addr = trimmed(place.address), addr != name {
                return "\(name) · \(addr)（\(coord)）"
            }
            return "\(name)（\(coord)）"
        }
        return FormattedPhoneCapability(
            module: "location",
            title: "位置与地图",
            summary: "搜索「\(cleanQuery)」找到 \(places.count) 处地点（首项：\(firstName)）",
            lines: lines
        )
    }

    public static func formatMusicSummary(
        nowPlayingTitle: String?,
        nowPlayingArtist: String?,
        playbackStatus: String?,
        librarySongCount: Int
    ) -> FormattedPhoneCapability {
        let cleanTitle = trimmed(nowPlayingTitle)
        let cleanArtist = trimmed(nowPlayingArtist)
        let status = trimmed(playbackStatus) ?? (cleanTitle == nil ? "未在播放" : "播放中")
        let trackDisplay = cleanTitle.map { title in
            cleanArtist.map { "\(title) — \($0)" } ?? title
        }
        let summary: String
        var lines: [String] = []
        if let trackDisplay {
            summary = "\(status)：\(trackDisplay)"
            lines.append("当前曲目：\(trackDisplay)")
            lines.append("播放状态：\(status)")
        } else {
            summary = "当前未在播放（曲库共 \(librarySongCount) 首）"
            lines.append("当前曲目：无")
            lines.append("播放状态：\(status)")
        }
        lines.append("媒体资料库曲目：\(librarySongCount) 首")
        return FormattedPhoneCapability(
            module: "music",
            title: "音乐",
            summary: summary,
            lines: lines
        )
    }

    public static func formatMusicSearch(
        query: String,
        matches: [MusicTrackInput]
    ) -> FormattedPhoneCapability {
        let cleanQuery = nonEmpty(query, fallback: "曲库")
        guard !matches.isEmpty else {
            return FormattedPhoneCapability(
                module: "music",
                title: "音乐",
                summary: "曲库中未找到匹配「\(cleanQuery)」的曲目",
                lines: ["搜索词：\(cleanQuery)", "匹配曲目：0 首"]
            )
        }
        let lines = matches.prefix(maxListedItems).map { track -> String in
            let title = nonEmpty(track.title, fallback: "（无标题）")
            if let artist = trimmed(track.artist) {
                return "\(title) — \(artist)"
            }
            return title
        }
        return FormattedPhoneCapability(
            module: "music",
            title: "音乐",
            summary: "搜索「\(cleanQuery)」匹配到 \(matches.count) 首曲目",
            lines: lines
        )
    }

    public static func formatHealthSummary(
        windowHours: Int,
        steps: Double?,
        walkingMeters: Double?,
        heartRate: Double?
    ) -> FormattedPhoneCapability {
        var summaryParts: [String] = []
        var lines: [String] = []
        if let steps {
            let formattedSteps = formatInteger(steps)
            summaryParts.append("步数 \(formattedSteps) 步")
            lines.append("步数：\(formattedSteps) 步")
        }
        if let walkingMeters {
            let distanceText = formatDistance(meters: walkingMeters)
            summaryParts.append("步行/跑步 \(distanceText)")
            lines.append("步行/跑步距离：\(distanceText)")
        }
        if let heartRate {
            let hrText = "\(Int(heartRate.rounded())) 次/分"
            summaryParts.append("平均心率 \(hrText)")
            lines.append("平均心率：\(hrText)")
        }
        guard !summaryParts.isEmpty else {
            return FormattedPhoneCapability(
                module: "health",
                title: "健康摘要",
                summary: "近 \(windowHours) 小时暂无健康记录",
                lines: ["近 \(windowHours) 小时暂无步数、距离或心率数据"]
            )
        }
        return FormattedPhoneCapability(
            module: "health",
            title: "健康摘要",
            summary: "近 \(windowHours) 小时：" + summaryParts.joined(separator: " · "),
            lines: ["时间范围：最近 \(windowHours) 小时"] + lines
        )
    }

    public static func formatCreatedAlarm(
        title: String,
        date: Date,
        timeZone: TimeZone = .current
    ) -> FormattedPhoneCapability {
        let cleanTitle = nonEmpty(title, fallback: "OPL Link 闹钟")
        let timeText = formatDateTime(date, timeZone: timeZone)
        return FormattedPhoneCapability(
            module: "alarms",
            title: "一次性闹钟",
            summary: "已设置闹钟「\(cleanTitle)」· \(timeText)",
            lines: [
                "标签：\(cleanTitle)",
                "响铃时间：\(timeText)",
                "管理归属：OPL Link"
            ]
        )
    }

    private static func trimmed(_ value: String?) -> String? {
        guard let value else { return nil }
        let clean = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return clean.isEmpty ? nil : clean
    }

    private static func nonEmpty(_ value: String?, fallback: String) -> String {
        trimmed(value) ?? fallback
    }

    private static func formatCoordinate(latitude: Double, longitude: Double) -> String {
        String(format: "%.5f, %.5f", locale: Locale(identifier: "en_US_POSIX"), latitude, longitude)
    }

    private static func formatInteger(_ value: Double) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .decimal
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.usesGroupingSeparator = true
        formatter.groupingSeparator = ","
        formatter.groupingSize = 3
        formatter.maximumFractionDigits = 0
        return formatter.string(from: NSNumber(value: Int(value.rounded()))) ?? "\(Int(value.rounded()))"
    }

    private static func formatDistance(meters: Double) -> String {
        if meters >= 1000 {
            let tenthsKm = (meters / 100.0).rounded() / 10.0
            return String(format: "%.1f 公里", locale: Locale(identifier: "en_US_POSIX"), tenthsKm)
        }
        return "\(Int(meters.rounded())) 米"
    }

    private static func gregorianCalendar(timeZone: TimeZone) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = Locale(identifier: "zh_CN")
        calendar.timeZone = timeZone
        return calendar
    }

    private static func makeDateFormatter(format: String, timeZone: TimeZone) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.timeZone = timeZone
        formatter.dateFormat = format
        return formatter
    }

    private static func formatDateTime(_ date: Date, timeZone: TimeZone) -> String {
        makeDateFormatter(format: "M月d日 HH:mm", timeZone: timeZone).string(from: date)
    }

    private static func formatEventRange(_ start: Date, end: Date, isAllDay: Bool, timeZone: TimeZone) -> String {
        let calendar = gregorianCalendar(timeZone: timeZone)
        let sameDay = calendar.isDate(start, inSameDayAs: end)
        let dayFmt = makeDateFormatter(format: "M月d日", timeZone: timeZone)
        let timeFmt = makeDateFormatter(format: "HH:mm", timeZone: timeZone)
        if isAllDay {
            return sameDay
                ? "\(dayFmt.string(from: start)) 全天"
                : "\(dayFmt.string(from: start))–\(dayFmt.string(from: end)) 全天"
        }
        if sameDay {
            let startTime = timeFmt.string(from: start)
            let endTime = timeFmt.string(from: end)
            return startTime == endTime
                ? "\(dayFmt.string(from: start)) \(startTime)"
                : "\(dayFmt.string(from: start)) \(startTime)–\(endTime)"
        }
        return "\(formatDateTime(start, timeZone: timeZone))–\(formatDateTime(end, timeZone: timeZone))"
    }
}
