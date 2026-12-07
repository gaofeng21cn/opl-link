import Foundation
import LinkCore

enum DemoContent {
    static func projection() -> SessionProjection {
        let source = #"""
        {"data":[
          {"id":"demo-temporary","title":"临时旅行查询","workspace":"/Users/demo/Documents/Codex/2026-11-16/travel","updatedAt":1794688400},
          {"id":"demo-temporary-two","title":"临时资料查询","workspace":"/Users/demo/Documents/Codex/2026-11-16/reference","updatedAt":1794688350},
          {"id":"demo-research","title":"过时研究标题","workspace":"/Users/demo/Research/COACH-CRC","updatedAt":1},
          {"id":"demo-research","title":"结直肠癌多组学研究汇报","preview":"汇报结构已整理，报告与演示稿可审阅。","workspace":"/Users/demo/Research/COACH-CRC","updatedAt":1794688200,"status":{"type":"idle"},"turns":[{"id":"turn-research","status":"completed","items":[{"id":"user-1","type":"userMessage","content":[{"type":"text","text":"帮我把研究结果整理成一份汇报，附上报告和演示稿。"}]},{"id":"tool-1","type":"commandExecution","command":"python prepare_report.py","aggregatedOutput":"已整理结果表与图。","status":"completed"},{"id":"tool-2","type":"fileChange","status":"completed","changes":[{"path":"analysis/summary.py"}]},{"id":"answer-1","type":"agentMessage","text":"汇报材料已整理好。\n\n**核心发现**\n\n- 队列与分子分型的主要结果已汇总。\n- 结果图与临床问题按同一条故事线组织。\n- 需要补充确认的内容在报告中逐项标出。\n\n### 审阅顺序\n\n| 材料 | 用途 |\n| --- | --- |\n| 研究报告 | 核对证据与结果 |\n| 汇报演示稿 | 检查讲述顺序 |\n\n1. 先核对主要结果。\n2. 再审阅临床解释。\n\n```python\nsummary = cohort.groupby(\"subtype\").size()\nprint(summary)\n```\n\n可以先查看 [研究报告](results/研究报告.pdf)，再审阅 [汇报演示稿](results/汇报演示稿.pptx)。"}]}]},
          {"id":"demo-review","title":"讲课幻灯片：术后随访","preview":"正在整理指南证据与图表。","workspace":"/Users/demo/Teaching/术后随访教学","updatedAt":1794688300,"status":{"type":"active"},"turns":[{"id":"turn-review","status":"inProgress","items":[{"id":"user-2","type":"userMessage","content":[{"type":"text","text":"检查这节课的证据和讲述顺序。"}]},{"id":"tool-3","type":"commandExecution","command":"读取参考资料","status":"inProgress","aggregatedOutput":"正在核对指南与引用。"},{"id":"answer-2","type":"agentMessage","text":"我正在核对这一节的关键证据，并把重复内容合并成一个更连贯的流程。"}]}]},
          {"id":"demo-approval","title":"整理项目参考材料","preview":"等待你确认文件整理操作。","workspace":"/Users/demo/Research/COACH-CRC","updatedAt":1794688100,"status":{"type":"active","activeFlags":["waitingOnApproval"]},"turns":[{"id":"turn-approval","status":"inProgress","items":[{"id":"user-3","type":"userMessage","content":[{"type":"text","text":"把本次研究的参考材料整理到结果文件夹。"}]}]}]}
        ]}
        """#
        var projection = SessionProjection()
        if let value = try? JSONValue.decode(Data(source.utf8)) { projection.replaceDirectory(value) }
        projection.isSynchronized = true
        projection.requests = [PendingRequest(.object(["id": .string("demo-request"), "method": .string("item/commandExecution/requestApproval"), "params": .object(["threadId": .string("demo-approval"), "command": .string("mkdir -p results/references"), "reason": .string("在当前项目下创建参考资料目录，原始材料会保留。")])]), ownerEpoch: projection.epoch),
            PendingRequest(.object(["id": .string("demo-question"), "method": .string("item/tool/requestUserInput"), "params": .object(["threadId": .string("demo-review"), "reason": .string("确认汇报材料的呈现方式。"), "questions": .array([
                .object(["id": .string("format"), "question": .string("这份汇报优先采用哪种呈现方式？"), "options": .array([.object(["label": .string("按临床问题组织"), "description": .string("先呈现问题，再用研究结果解释。")]), .object(["label": .string("按研究流程组织"), "description": .string("依次介绍队列、方法、结果与讨论。")])])]),
                .object(["id": .string("note"), "question": .string("还有哪些内容需要重点说明？")])
            ])])]), ownerEpoch: projection.epoch)]
        return projection
    }
}
