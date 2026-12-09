export interface PhoneContextItem {
  module: string;
  title: string;
  summary: string;
  lines: string[];
  rawText: string;
}

const MODULE_TITLE_MAP: Record<string, string> = {
  calendar: "日历",
  reminders: "提醒事项",
  location: "位置与地图",
  photos: "照片",
  music: "音乐",
  health: "健康摘要",
  alarms: "一次性闹钟",
};

const TITLE_MODULE_MAP = new Map<string, string>([
  ["日历", "calendar"],
  ["提醒", "reminders"],
  ["提醒事项", "reminders"],
  ["位置", "location"],
  ["位置与地图", "location"],
  ["照片", "photos"],
  ["音乐", "music"],
  ["健康", "health"],
  ["健康摘要", "health"],
  ["闹钟", "alarms"],
  ["一次性闹钟", "alarms"],
]);

const MUSIC_PLAYBACK_LABELS: Record<number, string> = {
  0: "已停止",
  1: "播放中",
  2: "已暂停",
  3: "已中断",
  4: "快进中",
  5: "快退中",
};

const BLOCK_HEADER_RE = /^\[手机能力[：:]\s*([^\]]+?)\]\s*$/;

function cleanString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function inferPhoneCapabilityModule(title: string): string {
  return TITLE_MODULE_MAP.get(title.trim()) ?? "phone";
}

export function formatPhoneContextBlock(item: Pick<PhoneContextItem, "title" | "summary" | "lines">): string {
  const rows = [`[手机能力：${item.title.trim() || "手机信息"}]`];
  if (item.summary.trim()) {
    rows.push(`摘要：${item.summary.trim()}`);
  }
  for (const line of item.lines) {
    const clean = line.trim();
    if (clean) rows.push(`- ${clean}`);
  }
  return `${rows.join("\n")}\n`;
}

function formatLocalDateTime(raw: unknown): string {
  const text = cleanString(raw);
  if (!text) return "";
  const swiftDc = /year:\s*(\d+)\s+month:\s*(\d+)\s+day:\s*(\d+)(?:[^\n]*?\bhour:\s*(\d+)\s+minute:\s*(\d+))?/i.exec(text);
  if (swiftDc) {
    const month = Number(swiftDc[2]);
    const day = Number(swiftDc[3]);
    if (swiftDc[4] !== undefined && swiftDc[5] !== undefined) {
      const hh = swiftDc[4].padStart(2, "0");
      const mm = swiftDc[5].padStart(2, "0");
      return `${month}月${day}日 ${hh}:${mm}`;
    }
    return `${month}月${day}日`;
  }
  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) return text;
  const date = new Date(parsed);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${date.getMonth() + 1}月${date.getDate()}日 ${hh}:${mm}`;
}

function formatLegacyCalendarRange(startRaw: unknown, endRaw: unknown, allDay: boolean): string {
  const startStr = formatLocalDateTime(startRaw);
  const endStr = formatLocalDateTime(endRaw);
  if (allDay) {
    const startDay = startStr.split(" ")[0] || startStr;
    const endDay = endStr.split(" ")[0] || endStr;
    if (!startDay) return "全天";
    return !endDay || startDay === endDay ? `${startDay} 全天` : `${startDay}–${endDay} 全天`;
  }
  if (startStr && endStr) {
    const [sDay, sTime] = startStr.split(" ");
    const [eDay, eTime] = endStr.split(" ");
    if (sDay && eDay && sDay === eDay && sTime && eTime) {
      return sTime === eTime ? `${sDay} ${sTime}` : `${sDay} ${sTime}–${eTime}`;
    }
    return `${startStr}–${endStr}`;
  }
  return startStr || endStr || "";
}

function formatCoord(lat: unknown, lon: unknown): string {
  if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)) return "";
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

function formatDistanceMeters(meters: number): string {
  if (meters >= 1000) return `${(Math.round(meters / 100) / 10).toFixed(1)} 公里`;
  return `${Math.round(meters)} 米`;
}

export function formatLegacyPhoneCapabilityJson(moduleTitle: string, rawJson: string): PhoneContextItem | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  const root = asRecord(parsed);
  if (!root) return null;
  const moduleKey = cleanString(root.module) || inferPhoneCapabilityModule(moduleTitle);
  const title = cleanString(moduleTitle) || MODULE_TITLE_MAP[moduleKey] || "手机能力";
  const value = asRecord(root.value) ?? root;
  const build = (summary: string, lines: string[]): PhoneContextItem => {
    const normalized = { module: moduleKey, title, summary, lines };
    return { ...normalized, rawText: formatPhoneContextBlock(normalized) };
  };

  if (moduleKey === "calendar") {
    if (value.created === true) {
      const eventTitle = cleanString(value.title) || "（无标题日程）";
      const when = formatLocalDateTime(value.start);
      return build(`已创建日程「${eventTitle}」`, [
        `标题：${eventTitle}`,
        ...(when ? [`开始时间：${when}`] : []),
        ...(value.invitees === false ? ["受邀人：无"] : []),
      ]);
    }
    const windowDays = typeof value.windowDays === "number" ? value.windowDays : 7;
    const events = Array.isArray(value.events) ? value.events.map(asRecord).filter((v): v is Record<string, unknown> => v !== null) : [];
    if (events.length === 0) {
      return build(`未来 ${windowDays} 天暂无日程`, [`未来 ${windowDays} 天内无安排日程`]);
    }
    const lines = events.slice(0, 20).map(ev => {
      const name = cleanString(ev.title) || "（无标题日程）";
      const when = formatLegacyCalendarRange(ev.start, ev.end, ev.allDay === true);
      return when ? `${name}（${when}）` : name;
    });
    if (events.length > 20) lines.push(`另有 ${events.length - 20} 个日程`);
    const firstName = cleanString(events[0].title) || "（无标题日程）";
    const firstWhen = formatLegacyCalendarRange(events[0].start, events[0].end, events[0].allDay === true);
    const summary = firstWhen
      ? `未来 ${windowDays} 天共 ${events.length} 个日程（最近：${firstName} · ${firstWhen}）`
      : `未来 ${windowDays} 天共 ${events.length} 个日程`;
    return build(summary, lines);
  }

  if (moduleKey === "reminders") {
    if (value.created === true) {
      const name = cleanString(value.title) || "（无标题提醒）";
      const due = formatLocalDateTime(value.due);
      return build(`已新建提醒「${name}」`, [`标题：${name}`, ...(due ? [`截止时间：${due}`] : [])]);
    }
    const items = Array.isArray(value.items) ? value.items.map(asRecord).filter((v): v is Record<string, unknown> => v !== null) : [];
    if (items.length === 0) {
      return build("暂无未完成提醒", ["当前没有未完成提醒事项"]);
    }
    const lines = items.slice(0, 20).map(it => {
      const name = cleanString(it.title) || "（无标题提醒）";
      const due = formatLocalDateTime(it.due);
      return due ? `${name}（截止 ${due}）` : name;
    });
    if (items.length > 20) lines.push(`另有 ${items.length - 20} 项未完成提醒`);
    const firstTitle = cleanString(items[0].title) || "（无标题提醒）";
    return build(`共 ${items.length} 项未完成提醒（首项：${firstTitle}）`, lines);
  }

  if (moduleKey === "location") {
    if (Array.isArray(value.places)) {
      const query = cleanString(value.query) || "附近地点";
      const places = value.places.map(asRecord).filter((v): v is Record<string, unknown> => v !== null);
      if (places.length === 0) {
        return build(`未找到与「${query}」相关的地点`, [`搜索词：${query}`, "匹配结果：0 处"]);
      }
      const lines = places.slice(0, 10).map(place => {
        const name = cleanString(place.name) || "（未命名地点）";
        const addr = cleanString(place.address);
        const coord = formatCoord(place.latitude, place.longitude);
        const label = addr && addr !== name ? `${name} · ${addr}` : name;
        return coord ? `${label}（${coord}）` : label;
      });
      const firstName = cleanString(places[0].name) || "（未命名地点）";
      return build(`搜索「${query}」找到 ${places.length} 处地点（首项：${firstName}）`, lines);
    }
    const addr = cleanString(value.address);
    const coord = formatCoord(value.latitude, value.longitude);
    const lines: string[] = [];
    if (addr) lines.push(`地点：${addr}`);
    if (coord) lines.push(`坐标：${coord}`);
    return build(addr || (coord ? `当前坐标 ${coord}` : "已读取当前位置"), lines);
  }

  if (moduleKey === "music") {
    if (Array.isArray(value.matches)) {
      const query = cleanString(value.query) || "曲库";
      const matches = value.matches.map(asRecord).filter((v): v is Record<string, unknown> => v !== null);
      if (matches.length === 0) {
        return build(`曲库中未找到匹配「${query}」的曲目`, [`搜索词：${query}`, "匹配曲目：0 首"]);
      }
      const lines = matches.slice(0, 20).map(m => {
        const song = cleanString(m.title) || "（无标题）";
        const artist = cleanString(m.artist);
        return artist ? `${song} — ${artist}` : song;
      });
      return build(`搜索「${query}」匹配到 ${matches.length} 首曲目`, lines);
    }
    const now = asRecord(value.nowPlaying);
    const songTitle = cleanString(now?.title);
    const artist = cleanString(now?.artist);
    const playbackCode = typeof now?.playback === "number" ? now.playback : -1;
    const status = MUSIC_PLAYBACK_LABELS[playbackCode] ?? (songTitle ? "播放中" : "未在播放");
    const count = typeof value.librarySongCount === "number" ? value.librarySongCount : 0;
    const track = songTitle ? (artist ? `${songTitle} — ${artist}` : songTitle) : "";
    return build(
      track ? `${status}：${track}` : `当前未在播放（曲库共 ${count} 首）`,
      [
        `当前曲目：${track || "无"}`,
        `播放状态：${status}`,
        `媒体资料库曲目：${count} 首`,
      ],
    );
  }

  if (moduleKey === "health") {
    const windowHours = typeof value.windowHours === "number" ? value.windowHours : 24;
    const summaryParts: string[] = [];
    const lines: string[] = [];
    if (typeof value.steps === "number" && Number.isFinite(value.steps)) {
      const steps = Math.round(value.steps).toLocaleString("en-US");
      summaryParts.push(`步数 ${steps} 步`);
      lines.push(`步数：${steps} 步`);
    }
    if (typeof value.walkingMeters === "number" && Number.isFinite(value.walkingMeters)) {
      const dist = formatDistanceMeters(value.walkingMeters);
      summaryParts.push(`步行/跑步 ${dist}`);
      lines.push(`步行/跑步距离：${dist}`);
    }
    if (typeof value.heartRate === "number" && Number.isFinite(value.heartRate)) {
      const hr = `${Math.round(value.heartRate)} 次/分`;
      summaryParts.push(`平均心率 ${hr}`);
      lines.push(`平均心率：${hr}`);
    }
    if (summaryParts.length === 0) {
      return build(`近 ${windowHours} 小时暂无健康记录`, [`近 ${windowHours} 小时暂无步数、距离或心率数据`]);
    }
    return build(`近 ${windowHours} 小时：${summaryParts.join(" · ")}`, [`时间范围：最近 ${windowHours} 小时`, ...lines]);
  }

  if (moduleKey === "alarms") {
    const name = cleanString(value.title) || "OPL Link 闹钟";
    const timeText = formatLocalDateTime(value.date);
    return build(
      timeText ? `已设置闹钟「${name}」· ${timeText}` : `已设置闹钟「${name}」`,
      [`标签：${name}`, ...(timeText ? [`响铃时间：${timeText}`] : []), "管理归属：OPL Link"],
    );
  }

  const fallbackLines: string[] = [];
  for (const [k, v] of Object.entries(value)) {
    if (v === null || v === undefined) continue;
    const rendered = typeof v === "string" || typeof v === "number" || typeof v === "boolean"
      ? String(v)
      : Array.isArray(v)
        ? `共 ${v.length} 项`
        : "已包含结构化信息";
    fallbackLines.push(`${k}：${rendered}`);
  }
  return build(fallbackLines[0] ?? `已附加${title}上下文`, fallbackLines);
}

export function extractPhoneCapabilityBlocks(rawText: string): {
  contexts: PhoneContextItem[];
  bodyText: string;
} {
  if (!rawText || !rawText.includes("[手机能力")) {
    return { contexts: [], bodyText: rawText };
  }

  const lines = rawText.replace(/\r\n?/g, "\n").split("\n");
  const contexts: PhoneContextItem[] = [];
  const bodyLines: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const headerMatch = BLOCK_HEADER_RE.exec(lines[i].trim());
    if (!headerMatch) {
      bodyLines.push(lines[i]);
      i++;
      continue;
    }

    const headerTitle = headerMatch[1].trim();
    const rawChunkLines = [lines[i]];
    let cursor = i + 1;
    while (cursor < lines.length && !lines[cursor].trim()) {
      rawChunkLines.push(lines[cursor]);
      cursor++;
    }

    if (cursor < lines.length && lines[cursor].trim().startsWith("{")) {
      const legacy = formatLegacyPhoneCapabilityJson(headerTitle, lines[cursor].trim());
      if (legacy) {
        contexts.push(legacy);
        i = cursor + 1;
        while (i < lines.length && !lines[i].trim()) i++;
        continue;
      }
    }

    let summary = "";
    const detailLines: string[] = [];
    let consumedContent = false;
    while (cursor < lines.length) {
      const trimmed = lines[cursor].trim();
      if (!trimmed || BLOCK_HEADER_RE.test(trimmed)) break;
      if (/^摘要[：:]/.test(trimmed)) {
        summary = trimmed.replace(/^摘要[：:]\s*/, "").trim();
        rawChunkLines.push(lines[cursor]);
        consumedContent = true;
        cursor++;
        continue;
      }
      if (/^[-*•]\s+/.test(trimmed)) {
        detailLines.push(trimmed.replace(/^[-*•]\s+/, "").trim());
        rawChunkLines.push(lines[cursor]);
        consumedContent = true;
        cursor++;
        continue;
      }
      if (!consumedContent && !summary) {
        summary = trimmed;
        rawChunkLines.push(lines[cursor]);
        consumedContent = true;
        cursor++;
        continue;
      }
      break;
    }

    if (consumedContent) {
      const resolvedSummary = summary || detailLines[0] || `已读取${headerTitle}`;
      contexts.push({
        module: inferPhoneCapabilityModule(headerTitle),
        title: headerTitle,
        summary: resolvedSummary,
        lines: detailLines,
        rawText: `${rawChunkLines.join("\n").trimEnd()}\n`,
      });
      i = cursor;
      while (i < lines.length && !lines[i].trim()) i++;
      continue;
    }

    bodyLines.push(lines[i]);
    i++;
  }

  return {
    contexts,
    bodyText: bodyLines.join("\n").trim(),
  };
}

export function parseComposerInsertPayload(payload: Record<string, unknown>): {
  phoneContexts: PhoneContextItem[];
  plainText: string;
} {
  const rawPhone = asRecord(payload.phoneContext);
  const rawText = typeof payload.text === "string" ? payload.text : "";
  if (rawPhone && cleanString(rawPhone.title) && cleanString(rawPhone.summary)) {
    const title = cleanString(rawPhone.title);
    const summary = cleanString(rawPhone.summary);
    const module = cleanString(rawPhone.module) || inferPhoneCapabilityModule(title);
    const lines = Array.isArray(rawPhone.lines)
      ? rawPhone.lines.map(item => cleanString(item)).filter(Boolean)
      : [];
    const blockText = rawText.trim() ? rawText : formatPhoneContextBlock({ title, summary, lines });
    return {
      phoneContexts: [{ module, title, summary, lines, rawText: blockText }],
      plainText: "",
    };
  }

  const extracted = extractPhoneCapabilityBlocks(rawText);
  return {
    phoneContexts: extracted.contexts,
    plainText: extracted.bodyText,
  };
}

export function composePromptWithPhoneContexts(contexts: PhoneContextItem[], userText: string): string {
  const parts = contexts
    .map(ctx => (ctx.rawText.trim() || formatPhoneContextBlock(ctx).trim()))
    .filter(Boolean);
  const trimmedUser = userText.trim();
  if (trimmedUser) parts.push(trimmedUser);
  return parts.join("\n\n");
}
