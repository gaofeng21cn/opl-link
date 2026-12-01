import SwiftUI
import LinkCore

struct RequestSheet: View {
    @Bindable var model: HostSession
    let request: PendingRequest
    @Environment(\.dismiss) private var dismiss
    @State private var page = 0
    @FocusState private var editingAnswer: Bool
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var answers: [String: [String]] = [:]
    @State private var custom: [String: String] = [:]
    @State private var busy = false
    @State private var failure: String?
    private var matchingItem: TimelineItem? {
        guard request.method == "item/fileChange/requestApproval",
              let conversation = model.selectedConversation,
              conversation.id == request.threadID,
              let itemID = request.params["itemId"].string else { return nil }
        let turnID = request.params["turnId"].string
        return conversation.turns.filter { turnID == nil || $0.id == turnID }.flatMap(\.items).first { $0.id == itemID }
    }
    private var changes: [FileChange] { request.scopedChanges(in: model.selectedConversation) }
    private var readableScope: Bool {
        request.method != "item/fileChange/requestApproval"
            || (matchingItem?.truncated != true && !changes.isEmpty && changes.allSatisfy { !$0.path.isEmpty && $0.diff != nil && ($0.diff?.utf8.count ?? 0) <= 65536 })
    }
    private var questions: [JSONValue] { request.params["questions"].array }
    private var current: JSONValue { questions.indices.contains(page) ? questions[page] : .null }
    private var questionID: String { current["id"].string ?? "question-\(page)" }
    private var actionLayout: AnyLayout { dynamicTypeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 12)) : AnyLayout(HStackLayout(spacing: 14)) }
    private var ready: Bool { !questions.isEmpty && questions.enumerated().allSatisfy { index, q in let key = q["id"].string ?? "question-\(index)"; return !(answers[key] ?? []).isEmpty || !(custom[key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } }
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if model.demo { Label("演示请求，不会发送给电脑", systemImage: "play.circle").font(.caption).foregroundStyle(LinkTheme.muted) }
                    if request.isQuestion { questionContent }
                    else {
                        Text(request.canApprove ? "允许这次操作？" : "请在电脑上处理").font(.title2.bold())
                        if let reason = request.params["reason"].string { Text(reason).font(.body).fixedSize(horizontal: false, vertical: true) }
                        if let command = request.params["command"].string {
                            ScrollView(.horizontal) { Text(command).font(.system(.subheadline, design: .monospaced)).textSelection(.enabled).padding(14) }
                                .background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: 14))
                        }
                        if let cwd = request.params["cwd"].string { Label(cwd, systemImage: "folder").font(.caption).foregroundStyle(LinkTheme.muted).textSelection(.enabled) }
                        if !request.canApprove { Text("这类权限需要在电脑上确认，手机不会替你扩大授权范围。").foregroundStyle(LinkTheme.muted) }
                        if request.method == "item/fileChange/requestApproval" {
                            if !readableScope {
                                Text("部分变更内容过长或尚未完整取回，你仍可直接允许本次操作或回电脑查看。")
                                    .font(.subheadline)
                                    .foregroundStyle(LinkTheme.muted)
                            }
                            ForEach(Array(changes.enumerated()), id: \.offset) { _, change in
                                VStack(alignment: .leading, spacing: 8) {
                                    Label(change.path, systemImage: "doc.badge.gearshape").font(.subheadline.weight(.medium)).textSelection(.enabled)
                                    ScrollView(.horizontal) { Text(change.diff ?? "").font(.system(.caption, design: .monospaced)).textSelection(.enabled).padding(12) }
                                        .background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                                }
                            }
                        }
                    }
                    if let failure { Text(failure).font(.footnote).foregroundStyle(.red) }
                }.padding(24).frame(maxWidth: 640).frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom) { actions.padding(20).frame(maxWidth: 680).frame(maxWidth: .infinity).background(.regularMaterial) }
            .background(LinkTheme.canvas)
            .navigationTitle(request.title).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("稍后") { dismiss() } } }
        }
        .presentationDetents([.large]).presentationDragIndicator(.visible)
        .task(id: request.id) {
            if request.method == "item/fileChange/requestApproval",
               matchingItem?.truncated == true,
               let turnID = request.params["turnId"].string ?? model.selectedConversation?.turns.first(where: { $0.items.contains(where: { $0.id == request.params["itemId"].string }) })?.id,
               let itemID = request.params["itemId"].string {
                _ = await model.fetchFullItem(turnID: turnID, itemID: itemID)
            }
        }
    }
    @ViewBuilder private var questionContent: some View {
        if questions.isEmpty {
            Text("问题内容尚未同步").font(.title2.bold())
            Text("请刷新桌面对话后重试。").foregroundStyle(LinkTheme.muted)
        } else {
            if questions.count > 1 { Text("问题 \(page + 1) / \(questions.count)").font(.subheadline).foregroundStyle(LinkTheme.muted) }
            Text(current["question"].string ?? current["header"].string ?? "需要你的意见").font(.title2.bold()).fixedSize(horizontal: false, vertical: true)
            ForEach(Array(current["options"].array.enumerated()), id: \.offset) { _, option in
                let label = option["label"].string ?? ""
                Button {
                    answers[questionID] = [label]; custom[questionID] = ""
                } label: {
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: (answers[questionID] ?? []).contains(label) ? "checkmark.circle.fill" : "circle").padding(.top, 2)
                        VStack(alignment: .leading, spacing: 5) {
                            Text(label).font(.body.weight(.medium)).foregroundStyle(LinkTheme.ink).fixedSize(horizontal: false, vertical: true)
                            if let description = option["description"].string { Text(description).font(.subheadline).foregroundStyle(LinkTheme.muted).fixedSize(horizontal: false, vertical: true) }
                        }; Spacer(minLength: 0)
                    }.padding(15).frame(maxWidth: .infinity, alignment: .leading)
                        .background((answers[questionID] ?? []).contains(label) ? LinkTheme.userMessage : LinkTheme.surface, in: RoundedRectangle(cornerRadius: 14))
                }.buttonStyle(.plain)
            }
            let key = questionID
            let answer = Binding(get: { custom[key] ?? "" }, set: { custom[key] = $0; answers[key] = [] })
            Group {
                if current["isSecret"].bool == true {
                    SecureField("输入你的回答", text: answer).textFieldStyle(.roundedBorder)
                } else {
                    TextField("或输入你的回答", text: answer, axis: .vertical)
                        .lineLimit(2...6).padding(14).background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: 14))
                }
            }
            .id(key)
            .focused($editingAnswer)
            .accessibilityIdentifier("questionAnswer")
        }
    }
    @ViewBuilder private var actions: some View {
        if request.isQuestion {
            HStack(spacing: 12) {
                if page > 0 { Button("上一题") { editingAnswer = false; page -= 1 }.buttonStyle(.bordered).controlSize(.large) }
                Button(page < questions.count - 1 ? "下一题" : "提交回答") {
                    if page < questions.count - 1 { editingAnswer = false; page += 1 }
                    else {
                        var submitted = answers
                        for (key, text) in custom where !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { submitted[key] = [text] }
                        perform(request.answers(submitted))
                    }
                }.buttonStyle(.borderedProminent).foregroundStyle(LinkTheme.onAccent).controlSize(.large).frame(maxWidth: .infinity)
                    .disabled(busy || (page == questions.count - 1 && !ready))
            }
        } else if request.canApprove {
            actionLayout {
                if request.canDecline { Button("拒绝") { perform(request.decision(false)) }.buttonStyle(.bordered).frame(maxWidth: .infinity) }
                if request.canAccept { Button("允许本次") { perform(request.decision(true)) }.buttonStyle(.borderedProminent).foregroundStyle(LinkTheme.onAccent).frame(maxWidth: .infinity).accessibilityIdentifier("approveOnce") }
                else { Button("到电脑上处理") { dismiss() }.buttonStyle(.bordered).frame(maxWidth: .infinity) }
            }.controlSize(.large).disabled(busy)
        } else { Button("回到对话") { dismiss() }.buttonStyle(.borderedProminent).foregroundStyle(LinkTheme.onAccent).controlSize(.large).frame(maxWidth: .infinity) }
    }
    private func perform(_ payload: JSONValue) {
        busy = true
        Task { if await model.respond(request, payload: payload) { dismiss() } else { failure = model.error }; busy = false }
    }
}
