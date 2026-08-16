import SwiftUI

struct PairingFlowView: View {
    let model: LinkAppModel
    @State private var showingScanner = false
    @State private var manualCode = ""

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("One Person Lab")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.secondary)
                        Text("OPL Link")
                            .font(.largeTitle.weight(.bold))
                        Text("连接你的桌面 AI 工作台")
                            .font(.title3)
                            .foregroundStyle(.secondary)
                    }

                    stateContent
                }
                .frame(maxWidth: 560, alignment: .leading)
                .padding(.horizontal, 24)
                .padding(.vertical, 32)
                .frame(maxWidth: .infinity, alignment: .center)
            }
            .navigationTitle("连接 OPL Link")
            .navigationBarTitleDisplayMode(.inline)
            .sheet(isPresented: $showingScanner) {
                PairingScannerSheet { code in
                    manualCode = code
                    Task { await model.claim(rawCode: code) }
                }
            }
        }
        .accessibilityIdentifier("pairingFlow")
    }

    @ViewBuilder
    private var stateContent: some View {
        switch model.pairingState {
        case .inviteRequired, .inviteRejected, .capacityUnavailable, .revoked:
            InviteRequiredView(model: model)
        case .readyToScan:
            ScanReadyView(model: model, manualCode: $manualCode, showingScanner: $showingScanner)
        case .claiming:
            ProgressView("正在请求配对…")
                .frame(maxWidth: .infinity, alignment: .center)
        case .awaitingDesktopConfirmation:
            ConfirmationView(model: model)
        default:
            ProgressView(model.pairingState.userTitle)
                .frame(maxWidth: .infinity, alignment: .center)
        }
    }
}

private struct InviteRequiredView: View {
    let model: LinkAppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("先在桌面 OPL App 中打开连接入口，并准备一次性邀请。")
                .foregroundStyle(.secondary)
            Label("只读任务与对话会从桌面同步", systemImage: "arrow.triangle.2.circlepath")
            Label("手机不会运行桌面 runtime", systemImage: "iphone.slash")
            Button {
                model.invitationAccepted()
            } label: {
                Label("我已获得邀请", systemImage: "checkmark.circle")
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .accessibilityIdentifier("continueInviteButton")
            if model.pairingState == .inviteRejected {
                Text("邀请已失效，请从桌面重新发起连接。")
                    .foregroundStyle(.secondary)
            } else if model.pairingState == .capacityUnavailable {
                Text("当前配对席位不可用，请稍后再试。")
                    .foregroundStyle(.secondary)
            } else if model.pairingState == .revoked {
                Text("此前的配对已撤销；请先重新获得邀请。")
                    .foregroundStyle(.secondary)
            }
        }
    }
}

private struct ScanReadyView: View {
    let model: LinkAppModel
    @Binding var manualCode: String
    @Binding var showingScanner: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("在桌面 OPL App 的连接入口展示二维码，然后用 iPhone 扫描。二维码只短时有效且只使用一次。")
                .foregroundStyle(.secondary)
            Button {
                showingScanner = true
            } label: {
                Label("扫描配对二维码", systemImage: "qrcode.viewfinder")
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .accessibilityIdentifier("scanCodeButton")

            VStack(alignment: .leading, spacing: 8) {
                Text("无法使用相机？")
                    .font(.headline)
                TextField("粘贴完整配对内容", text: $manualCode)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)
                    .accessibilityIdentifier("manualPairingCode")
                Button {
                    Task { await model.claim(rawCode: manualCode) }
                } label: {
                    Label("继续", systemImage: "arrow.right")
                }
                .buttonStyle(.bordered)
                .disabled(manualCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.isBusy)
                .accessibilityIdentifier("claimCodeButton")
            }
        }
    }
}

private struct ConfirmationView: View {
    let model: LinkAppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Label("请在桌面端比较以下认证短语", systemImage: "checkmark.shield")
                .font(.headline)
            Text(model.authenticationString ?? "等待桌面返回认证短语")
                .font(.title3.monospaced().weight(.semibold))
                .textSelection(.enabled)
                .accessibilityLabel("认证短语 \(model.authenticationString ?? "等待中")")
                .accessibilityIdentifier("authenticationString")
            Text("只有两端短语一致时才继续。桌面确认后，点击下面按钮读取最新配对状态。")
                .foregroundStyle(.secondary)
            Button {
                Task { await model.completeDesktopConfirmation() }
            } label: {
                Label("桌面已确认，继续连接", systemImage: "arrow.forward.circle")
            }
            .buttonStyle(.borderedProminent)
            .disabled(model.isBusy)
            .accessibilityIdentifier("completePairingButton")
        }
    }
}

struct PairingScannerSheet: View {
    @Environment(\.dismiss) private var dismiss
    let onCode: (String) -> Void
    @State private var manualCode = ""

    var body: some View {
        NavigationStack {
            VStack(spacing: 18) {
                QRScannerView { value in
                    onCode(value)
                    dismiss()
                }
                .frame(minHeight: 220)
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .accessibilityLabel("二维码扫描区域")

                Text("相机不可用时可粘贴桌面提供的完整配对内容。12 字符手动码暂未实现。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                TextField("完整配对内容", text: $manualCode)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)
                    .accessibilityIdentifier("sheetManualPairingCode")
                Button {
                    onCode(manualCode)
                    dismiss()
                } label: {
                    Label("使用此配对内容", systemImage: "arrow.right")
                }
                .buttonStyle(.borderedProminent)
                .disabled(manualCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityIdentifier("sheetClaimCodeButton")
                Spacer()
            }
            .padding(24)
            .navigationTitle("扫描配对")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
            }
        }
    }
}

#if canImport(AVFoundation)
import AVFoundation
import UIKit

struct QRScannerView: UIViewControllerRepresentable {
    let onCode: (String) -> Void

    func makeUIViewController(context: Context) -> QRScannerViewController {
        let controller = QRScannerViewController()
        controller.onCode = onCode
        return controller
    }

    func updateUIViewController(_ uiViewController: QRScannerViewController, context: Context) {
        uiViewController.onCode = onCode
    }
}

final class QRScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onCode: ((String) -> Void)?
    private let session = AVCaptureSession()
    private var previewLayer: AVCaptureVideoPreviewLayer?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .secondarySystemBackground
        guard let device = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) else { return }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        view.layer.addSublayer(layer)
        previewLayer = layer
        session.startRunning()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard let value = (metadataObjects.first as? AVMetadataMachineReadableCodeObject)?.stringValue else { return }
        session.stopRunning()
        onCode?(value)
    }
}
#else
struct QRScannerView: View {
    let onCode: (String) -> Void
    var body: some View {
        ContentUnavailableView("相机不可用", systemImage: "camera.slash", description: Text("请粘贴下面的完整配对内容。"))
    }
}
#endif
