import XCTest
@testable import LinkCore

final class PhoneCapabilityFormattingTests: XCTestCase {
    private let shanghai = TimeZone(identifier: "Asia/Shanghai")!

    private func date(year: Int, month: Int, day: Int, hour: Int, minute: Int) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = shanghai
        return calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))!
    }

    private func assertNoJson(_ context: FormattedPhoneCapability) {
        let text = context.blockText
        XCTAssertFalse(text.contains("{\""))
        XCTAssertFalse(text.contains("\"module\""))
        XCTAssertFalse(text.contains("\"value\""))
        XCTAssertFalse(text.contains("<null>"))
    }

    func testCalendarFormattingPopulatedAndEmpty() {
        let empty = PhoneCapabilityFormatter.formatCalendarEvents(windowDays: 7, events: [], timeZone: shanghai)
        XCTAssertEqual(empty.title, "日历")
        XCTAssertEqual(empty.summary, "未来 7 天暂无日程")
        assertNoJson(empty)

        let events = [
            PhoneCapabilityFormatter.CalendarEventInput(
                title: "产品周会",
                start: date(year: 2026, month: 12, day: 10, hour: 9, minute: 0),
                end: date(year: 2026, month: 12, day: 10, hour: 10, minute: 30),
                isAllDay: false
            ),
            PhoneCapabilityFormatter.CalendarEventInput(
                title: "外地学术会议",
                start: date(year: 2026, month: 12, day: 11, hour: 0, minute: 0),
                end: date(year: 2026, month: 12, day: 11, hour: 23, minute: 59),
                isAllDay: true
            ),
        ]
        let result = PhoneCapabilityFormatter.formatCalendarEvents(windowDays: 7, events: events, timeZone: shanghai)
        XCTAssertEqual(result.summary, "未来 7 天共 2 个日程（最近：产品周会 · 12月10日 09:00–10:30）")
        XCTAssertEqual(result.lines, [
            "产品周会（12月10日 09:00–10:30）",
            "外地学术会议（12月11日 全天）",
        ])
        assertNoJson(result)
    }

    func testRemindersAndAlarmFormatting() {
        let due = date(year: 2026, month: 12, day: 10, hour: 18, minute: 15)
        let reminders = PhoneCapabilityFormatter.formatReminders(
            items: [
                .init(title: "提交审核材料", dueDate: due),
                .init(title: "整理实验记录", dueDate: nil),
            ],
            timeZone: shanghai
        )
        XCTAssertEqual(reminders.summary, "共 2 项未完成提醒（首项：提交审核材料）")
        XCTAssertEqual(reminders.lines, [
            "提交审核材料（截止 12月10日 18:15）",
            "整理实验记录",
        ])
        assertNoJson(reminders)

        let alarm = PhoneCapabilityFormatter.formatCreatedAlarm(title: "实验室例会", date: due, timeZone: shanghai)
        XCTAssertEqual(alarm.summary, "已设置闹钟「实验室例会」· 12月10日 18:15")
        XCTAssertEqual(alarm.lines, ["标签：实验室例会", "响铃时间：12月10日 18:15", "管理归属：OPL Link"])
        assertNoJson(alarm)
    }

    func testLocationMusicAndHealthFormatting() {
        let loc = PhoneCapabilityFormatter.formatCurrentLocation(latitude: 31.23041, longitude: 121.4737, address: "上海市黄浦区人民大道")
        XCTAssertEqual(loc.summary, "上海市黄浦区人民大道")
        XCTAssertEqual(loc.lines, ["地点：上海市黄浦区人民大道", "坐标：31.23041, 121.47370"])
        assertNoJson(loc)

        let search = PhoneCapabilityFormatter.formatLocationSearch(
            query: "中山医院",
            places: [.init(name: "复旦大学附属中山医院", address: "徐汇区枫林路180号", latitude: 31.196, longitude: 121.456)]
        )
        XCTAssertEqual(search.summary, "搜索「中山医院」找到 1 处地点（首项：复旦大学附属中山医院）")
        XCTAssertEqual(search.lines, ["复旦大学附属中山医院 · 徐汇区枫林路180号（31.19600, 121.45600）"])

        let music = PhoneCapabilityFormatter.formatMusicSummary(
            nowPlayingTitle: "Clair de Lune",
            nowPlayingArtist: "Debussy",
            playbackStatus: "播放中",
            librarySongCount: 42
        )
        XCTAssertEqual(music.summary, "播放中：Clair de Lune — Debussy")
        XCTAssertEqual(music.lines, ["当前曲目：Clair de Lune — Debussy", "播放状态：播放中", "媒体资料库曲目：42 首"])
        assertNoJson(music)

        let health = PhoneCapabilityFormatter.formatHealthSummary(windowHours: 24, steps: 6420, walkingMeters: 4850, heartRate: 72)
        XCTAssertEqual(health.summary, "近 24 小时：步数 6,420 步 · 步行/跑步 4.9 公里 · 平均心率 72 次/分")
        XCTAssertEqual(health.lines, ["时间范围：最近 24 小时", "步数：6,420 步", "步行/跑步距离：4.9 公里", "平均心率：72 次/分"])
        assertNoJson(health)

        let emptyHealth = PhoneCapabilityFormatter.formatHealthSummary(windowHours: 24, steps: nil, walkingMeters: 420, heartRate: nil)
        XCTAssertEqual(emptyHealth.lines, ["时间范围：最近 24 小时", "步行/跑步距离：420 米"])
    }
}
