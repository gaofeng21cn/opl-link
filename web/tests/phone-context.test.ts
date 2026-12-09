import assert from "node:assert/strict";
import test from "node:test";
import {
  composePromptWithPhoneContexts,
  extractPhoneCapabilityBlocks,
  formatLegacyPhoneCapabilityJson,
  parseComposerInsertPayload,
} from "../src/phone-context.ts";

test("formatLegacyPhoneCapabilityJson converts all legacy iOS phone capability JSON payloads into human-readable Chinese cards", () => {
  const calendar = formatLegacyPhoneCapabilityJson(
    "日历",
    JSON.stringify({
      module: "calendar",
      value: {
        windowDays: 7,
        events: [
          { title: "组会", start: "2026-12-10T01:00:00Z", end: "2026-12-10T02:00:00Z", allDay: false },
        ],
      },
    }),
  )!;
  assert.equal(calendar.title, "日历");
  assert.match(calendar.summary, /未来 7 天共 1 个日程（最近：组会/);
  assert.equal(calendar.lines.length, 1);
  assert.doesNotMatch(calendar.lines[0], /\{\s*"|windowDays/);

  const reminders = formatLegacyPhoneCapabilityJson(
    "提醒事项",
    JSON.stringify({
      module: "reminders",
      value: {
        items: [
          { title: "提交月报", due: "calendar: gregorian (fixed) year: 2026 month: 12 day: 12 hour: 18 minute: 30 isLeapMonth: false" },
          { title: "买咖啡豆", due: null },
        ],
      },
    }),
  )!;
  assert.equal(reminders.summary, "共 2 项未完成提醒（首项：提交月报）");
  assert.deepEqual(reminders.lines, ["提交月报（截止 12月12日 18:30）", "买咖啡豆"]);

  const location = formatLegacyPhoneCapabilityJson(
    "位置与地图",
    JSON.stringify({
      module: "location",
      value: { latitude: 31.23041, longitude: 121.4737, address: "上海市人民大道" },
    }),
  )!;
  assert.equal(location.summary, "上海市人民大道");
  assert.deepEqual(location.lines, ["地点：上海市人民大道", "坐标：31.23041, 121.47370"]);

  const music = formatLegacyPhoneCapabilityJson(
    "音乐",
    JSON.stringify({
      module: "music",
      value: { nowPlaying: { title: "River", artist: "Joni", playback: 1 }, librarySongCount: 88 },
    }),
  )!;
  assert.equal(music.summary, "播放中：River — Joni");
  assert.deepEqual(music.lines, ["当前曲目：River — Joni", "播放状态：播放中", "媒体资料库曲目：88 首"]);

  const health = formatLegacyPhoneCapabilityJson(
    "健康摘要",
    JSON.stringify({
      module: "health",
      value: { windowHours: 24, steps: 6420, walkingMeters: 4850, heartRate: null },
    }),
  )!;
  assert.equal(health.summary, "近 24 小时：步数 6,420 步 · 步行/跑步 4.9 公里");
  assert.deepEqual(health.lines, ["时间范围：最近 24 小时", "步数：6,420 步", "步行/跑步距离：4.9 公里"]);

  const alarm = formatLegacyPhoneCapabilityJson(
    "一次性闹钟",
    JSON.stringify({
      module: "alarms",
      value: { created: true, id: "abc", title: "实验提醒", date: "2026-12-10T01:00:00Z", owner: "OPL Link" },
    }),
  )!;
  assert.match(alarm.summary, /^已设置闹钟「实验提醒」/);
  assert.equal(alarm.lines.at(-1), "管理归属：OPL Link");
});

test("extractPhoneCapabilityBlocks and parseComposerInsertPayload preserve body text and round-trip cleanly", () => {
  const legacyMessage = '[手机能力：健康摘要]\n{"module":"health","value":{"heartRate":72,"steps":5120,"walkingMeters":820,"windowHours":24}}\n\n帮我评估今天的活动量';
  const legacyExtracted = extractPhoneCapabilityBlocks(legacyMessage);
  assert.equal(legacyExtracted.contexts.length, 1);
  assert.equal(legacyExtracted.contexts[0].summary, "近 24 小时：步数 5,120 步 · 步行/跑步 820 米 · 平均心率 72 次/分");
  assert.equal(legacyExtracted.bodyText, "帮我评估今天的活动量");

  const structuredInsert = parseComposerInsertPayload({
    text: "[手机能力：日历]\n摘要：未来 7 天共 1 个日程\n- 评审会（12月10日 14:00–15:00）\n",
    phoneContext: {
      module: "calendar",
      title: "日历",
      summary: "未来 7 天共 1 个日程",
      lines: ["评审会（12月10日 14:00–15:00）"],
    },
  });
  assert.equal(structuredInsert.plainText, "");
  assert.equal(structuredInsert.phoneContexts.length, 1);
  assert.equal(structuredInsert.phoneContexts[0].title, "日历");

  const composed = composePromptWithPhoneContexts(structuredInsert.phoneContexts, "帮我看看今天下午有没有冲突");
  const roundTripped = extractPhoneCapabilityBlocks(composed);
  assert.equal(roundTripped.contexts.length, 1);
  assert.equal(roundTripped.contexts[0].summary, "未来 7 天共 1 个日程");
  assert.deepEqual(roundTripped.contexts[0].lines, ["评审会（12月10日 14:00–15:00）"]);
  assert.equal(roundTripped.bodyText, "帮我看看今天下午有没有冲突");
});
