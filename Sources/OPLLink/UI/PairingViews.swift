import SwiftUI

struct PairingFlowView: View {
    let model: LinkAppModel
    @State private var showingScanner = false
    @State private var manualCode = ""

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    brandHeader
                    stateContent
                }
                .frame(maxWidth: 520, alignment: .leading)
                .padding(.horizontal, LinkTheme.pagePadding)
                .padding(.top, 28)
                .padding(.bottom, 36)
                .frame(maxWidth: .infinity, alignment: .center)
            }
            .scrollIndicators(.hidden)
            .linkPageBackground()
            .toolbar(.hidden, for: .navigationBar)
            .sheet(isPresented: $showingScanner) {
                PairingScannerSheet { code in
                    manualCode = code
                    Task { await model.claim(rawCode: code) }
                }
                .presentationDragIndicator(.visible)
            }
        }
        .accessibilityIdentifier("pairingFlow")
    }

    private var brandHeader: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack(spacing: 12) {
                LinkBrandMark(size: 46)
                VStack(alignment: .leading, spacing: 2) {
                    Text("ONE PERSON LAB")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(.secondary)
                    Text("REMOTE AI WORKSPACE")
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(LinkTheme.accentStrong)
                }
                Spacer(minLength: 8)
                LinkStatusPill(
                    title: model.pairingState.userTitle,
                    systemImage: model.pairingState.linkSymbol,
                    tone: model.pairingState.linkTone
                )
            }

            VStack(alignment: .leading, spacing: 7) {
                Text("OPL Link")
                    .font(.largeTitle.weight(.bold))
                    .foregroundStyle(.primary)
                Text("随时接入你的桌面 AI 工作台")
                    .font(.title3.weight(.medium))
                    .foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder
    private var stateContent: some View {
        switch model.pairingState {
        case .inviteRequired, .inviteRejected, .capacityUnavailable, .revoked:
            InviteRequiredView(model: model)
        case .readyToScan:
            ScanReadyView(model: model, manualCode: $manualCode, showingScanner: $showingScanner)
        case .claiming:
            PairingProgressView(
                title: "正在验证邀请",
                detail: "正在建立这台 iPhone 与桌面端的安全关系"
            )
        case .awaitingDesktopConfirmation:
            ConfirmationView(model: model)
        default:
            PairingProgressView(
                title: model.pairingState.userTitle,
                detail: "正在完成端到端加密连接"
            )
        }
    }
}

private struct InviteRequiredView: View {
    let model: LinkAppModel

    var body: some View {
        LinkSurface(padding: 18) {
            VStack(alignment: .leading, spacing: 18) {
                PairingSectionHeader(
                    step: "01",
                    title: "连接桌面 OPL App",
                    detail: "在桌面端打开 OPL Link，获取一次性邀请。",
                    systemImage: "desktopcomputer"
                )

                HStack(spacing: 10) {
                    PairingTrustItem(title: "端到端加密", systemImage: "lock.shield.fill")
                    PairingTrustItem(title: "一次性配对", systemImage: "qrcode")
                }

                Button {
                    model.invitationAccepted()
                } label: {
                    Label("我已获得邀请", systemImage: "arrow.right")
                        .font(.headline)
                        .frame(maxWidth: .infinity)
                }
                .controlSize(.large)
                .linkPrimaryAction()
                .accessibilityIdentifier("continueInviteButton")

                if let notice = stateNotice {
                    Label(notice, systemImage: "exclamationmark.circle.fill")
                        .font(.footnote)
                        .foregroundStyle(LinkTheme.attention)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private var stateNotice: String? {
        switch model.pairingState {
        case .inviteRejected: return "邀请已失效，请从桌面重新发起。"
        case .capacityUnavailable: return "当前配对席位不可用，请稍后再试。"
        case .revoked: return "此前的配对已撤销，需要重新获得邀请。"
        default: return nil
        }
    }
}

private struct ScanReadyView: View {
    let model: LinkAppModel
    @Binding var manualCode: String
    @Binding var showingScanner: Bool

    var body: some View {
        LinkSurface(padding: 18) {
            VStack(alignment: .leading, spacing: 18) {
                PairingSectionHeader(
                    step: "02",
                    title: "扫描桌面二维码",
                    detail: "二维码短时有效，使用后立即失效。",
                    systemImage: "qrcode.viewfinder"
                )

                Button {
                    showingScanner = true
                } label: {
                    Label("扫描配对二维码", systemImage: "qrcode.viewfinder")
                        .font(.headline)
                        .frame(maxWidth: .infinity)
                }
                .controlSize(.large)
                .linkPrimaryAction()
                .accessibilityIdentifier("scanCodeButton")

                HStack(spacing: 12) {
                    Rectangle()
                        .fill(LinkTheme.hairline)
                        .frame(height: 1)
                    Text("或手动输入")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize()
                    Rectangle()
                        .fill(LinkTheme.hairline)
                        .frame(height: 1)
                }

                HStack(alignment: .center, spacing: 10) {
                    TextField("12 位配对码或完整配对内容", text: $manualCode)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .submitLabel(.continue)
                        .onSubmit(claimManualCode)
                        .accessibilityIdentifier("manualPairingCode")

                    Button(action: claimManualCode) {
                        Image(systemName: "arrow.right")
                            .font(.body.weight(.bold))
                            .frame(width: 24, height: 24)
                    }
                    .linkSecondaryAction()
                    .disabled(manualCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.isBusy)
                    .accessibilityLabel("继续")
                    .accessibilityIdentifier("claimCodeButton")
                }
                .linkInputSurface()
            }
        }
    }

    private func claimManualCode() {
        Task { await model.claim(rawCode: manualCode) }
    }
}

private struct ConfirmationView: View {
    let model: LinkAppModel

    var body: some View {
        LinkSurface(padding: 18) {
            VStack(alignment: .leading, spacing: 18) {
                PairingSectionHeader(
                    step: "03",
                    title: "确认安全短语",
                    detail: "请确认 iPhone 与桌面显示完全一致。",
                    systemImage: "checkmark.shield"
                )

                VStack(alignment: .leading, spacing: 7) {
                    Text("安全短语")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text(model.authenticationString ?? "等待桌面返回认证短语")
                        .font(.title3.monospaced().weight(.semibold))
                        .foregroundStyle(.primary)
                        .textSelection(.enabled)
                        .accessibilityLabel("认证短语 \(model.authenticationString ?? "等待中")")
                        .accessibilityIdentifier("authenticationString")
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(LinkTheme.surfaceMuted, in: RoundedRectangle(cornerRadius: LinkTheme.cornerRadius, style: .continuous))

                Button {
                    Task { await model.completeDesktopConfirmation() }
                } label: {
                    Label("短语一致，完成连接", systemImage: "checkmark")
                        .font(.headline)
                        .frame(maxWidth: .infinity)
                }
                .controlSize(.large)
                .linkPrimaryAction()
                .disabled(model.isBusy)
                .accessibilityIdentifier("completePairingButton")
            }
        }
    }
}

private struct PairingProgressView: View {
    let title: String
    let detail: String

    var body: some View {
        LinkSurface(padding: 24) {
            VStack(spacing: 16) {
                ProgressView()
                    .controlSize(.large)
                    .tint(LinkTheme.accent)
                VStack(spacing: 5) {
                    Text(title)
                        .font(.headline)
                    Text(detail)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
            }
            .frame(maxWidth: .infinity)
        }
    }
}

private struct PairingSectionHeader: View {
    let step: String
    let title: String
    let detail: String
    let systemImage: String

    var body: some View {
        HStack(alignment: .top, spacing: 13) {
            LinkIconTile(systemImage: systemImage, size: 42)
            VStack(alignment: .leading, spacing: 5) {
                Text("步骤 \(step)")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(LinkTheme.accentStrong)
                Text(title)
                    .font(.title3.weight(.semibold))
                Text(detail)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

private struct PairingTrustItem: View {
    let title: String
    let systemImage: String

    var body: some View {
        Label(title, systemImage: systemImage)
            .font(.caption.weight(.medium))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity)
            .background(LinkTheme.surfaceMuted, in: RoundedRectangle(cornerRadius: LinkTheme.cornerRadius, style: .continuous))
    }
}

struct PairingScannerSheet: View {
    @Environment(\.dismiss) private var dismiss
    let onCode: (String) -> Void
    @State private var manualCode = ""

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 20) {
                    QRScannerView { value in
                        onCode(value)
                        dismiss()
                    }
                    .aspectRatio(1, contentMode: .fit)
                    .frame(maxWidth: 480)
                    .clipShape(RoundedRectangle(cornerRadius: LinkTheme.cornerRadius, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: LinkTheme.cornerRadius, style: .continuous)
                            .stroke(LinkTheme.accent.opacity(0.75), lineWidth: 2)
                    }
                    .accessibilityLabel("二维码扫描区域")

                    LinkSurface {
                        VStack(alignment: .leading, spacing: 12) {
                            Label("手动配对", systemImage: "text.cursor")
                                .font(.headline)
                            TextField("12 位配对码或完整配对内容", text: $manualCode)
                                .textInputAutocapitalization(.characters)
                                .autocorrectionDisabled()
                                .submitLabel(.continue)
                                .onSubmit(useManualCode)
                                .accessibilityIdentifier("sheetManualPairingCode")
                                .linkInputSurface()
                            Button(action: useManualCode) {
                                Label("使用此配对内容", systemImage: "arrow.right")
                                    .frame(maxWidth: .infinity)
                            }
                            .controlSize(.large)
                            .linkPrimaryAction()
                            .disabled(manualCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            .accessibilityIdentifier("sheetClaimCodeButton")
                        }
                    }
                }
                .padding(.horizontal, LinkTheme.pagePadding)
                .padding(.vertical, 16)
            }
            .scrollDismissesKeyboard(.interactively)
            .linkPageBackground()
            .navigationTitle("扫描配对")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
            }
        }
    }

    private func useManualCode() {
        onCode(manualCode)
        dismiss()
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
