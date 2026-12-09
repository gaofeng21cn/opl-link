import SwiftUI
import AVFoundation

struct PairingSheet: View {
    @Bindable var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var camera = false
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    Image(systemName: "qrcode.viewfinder").font(.system(size: 46, weight: .light)).padding(.top, 12)
                    VStack(alignment: .leading, spacing: 10) {
                        if model.pushBindSuccessMessage != nil {
                            Text("推送通知已绑定").font(.title.bold())
                            Text("该服务已关联本台手机的安全推送接收通道。")
                                .font(.body).foregroundStyle(LinkTheme.muted).fixedSize(horizontal: false, vertical: true)
                        } else if model.pushBindCandidate != nil {
                            Text("确认绑定推送通知").font(.title.bold())
                            Text("请确认你要将当前手机绑定为以下服务的安全告警通知接收设备。")
                                .font(.body).foregroundStyle(LinkTheme.muted).fixedSize(horizontal: false, vertical: true)
                        } else {
                            Text(model.pairingCandidate == nil ? "扫码连接设备" : "确认这台设备").font(.title.bold())
                            Text(model.pairingCandidate == nil ? "在 Mac、Linux、Windows、Android 平板或云端工作空间的 OPL 服务中生成配对二维码。" : "请确认这正是你在原设备上生成的二维码。两端显示的设备安全指纹应一致。")
                                .font(.body).foregroundStyle(LinkTheme.muted).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    if let success = model.pushBindSuccessMessage {
                        VStack(alignment: .leading, spacing: 12) {
                            Label(success, systemImage: "checkmark.seal.fill").font(.headline).foregroundStyle(LinkTheme.verified)
                            Text("后续该服务出现异常或恢复时，将通过安全通道推送到这台手机。")
                                .font(.subheadline).foregroundStyle(LinkTheme.muted)
                        }.padding(20).frame(maxWidth: .infinity, alignment: .leading).background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: 18))
                        Button {
                            model.pushBindSuccessMessage = nil
                            dismiss()
                        } label: {
                            Text("完成").frame(maxWidth: .infinity).padding(.vertical, 7)
                        }.buttonStyle(.borderedProminent).tint(LinkTheme.accentFill).foregroundStyle(LinkTheme.onAccent).controlSize(.large)
                    } else if let pushBind = model.pushBindCandidate {
                        VStack(alignment: .leading, spacing: 12) {
                            Label(pushBind.label, systemImage: "bell.badge.fill").font(.headline)
                            Text(pushBind.endpointURL.host ?? pushBind.endpointURL.absoluteString)
                                .font(.system(.subheadline, design: .monospaced)).textSelection(.enabled)
                            Text("仅授权该服务向本机推送安全通知，不会授权其访问或控制你的设备。")
                                .font(.subheadline).foregroundStyle(LinkTheme.muted)
                        }.padding(20).frame(maxWidth: .infinity, alignment: .leading).background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: 18))
                        Button { Task { await model.confirmPushBind() } } label: {
                            HStack { if model.pushBinding { ProgressView() }; Text("确认并绑定推送").frame(maxWidth: .infinity) }.padding(.vertical, 7)
                        }.buttonStyle(.borderedProminent).tint(LinkTheme.accentFill).foregroundStyle(LinkTheme.onAccent).controlSize(.large).disabled(model.pushBinding)
                        Button("重新扫描") {
                            model.pushBindCandidate = nil; model.pairingInput = ""; model.error = nil; camera = true
                        }.disabled(model.pushBinding)
                    } else if let peer = model.pairingCandidate?.remote {
                        VStack(alignment: .leading, spacing: 12) {
                            Label("设备身份", systemImage: "laptopcomputer").font(.headline)
                            Text(peer.fingerprint).font(.system(.title3, design: .monospaced).weight(.medium)).textSelection(.enabled).accessibilityIdentifier("hostFingerprint")
                            Text("只有这台设备可以解密你的对话和文件。")
                                .font(.subheadline).foregroundStyle(LinkTheme.muted)
                        }.padding(20).frame(maxWidth: .infinity, alignment: .leading).background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: 18))
                        Button { Task { await model.pair(model.pairingInput, confirmed: true) } } label: {
                            HStack { if model.pairing { ProgressView() }; Text("确认并连接").frame(maxWidth: .infinity) }.padding(.vertical, 7)
                        }.buttonStyle(.borderedProminent).tint(LinkTheme.accentFill).foregroundStyle(LinkTheme.onAccent).controlSize(.large).disabled(model.pairing).accessibilityIdentifier("confirmComputer")
                        Button("重新扫描") { model.pairingCandidate = nil; model.pairingInput = ""; camera = true }.disabled(model.pairing)
                    } else {
                    Button { camera = true } label: { Label("扫描设备上的二维码", systemImage: "camera").frame(maxWidth: .infinity).padding(.vertical, 7) }
                        .buttonStyle(.borderedProminent).tint(LinkTheme.accentFill).foregroundStyle(LinkTheme.onAccent).controlSize(.large).buttonBorderShape(.capsule)
                    Divider().padding(.vertical, 4)
                    VStack(alignment: .leading, spacing: 10) {
                        PasteButton(payloadType: String.self) { values in
                            if let value = values.first { Task { await model.pair(value) } }
                        }.labelStyle(.titleAndIcon).buttonStyle(.bordered).controlSize(.large).accessibilityLabel("粘贴配对内容")
                        Text("配对二维码两分钟内有效，只能使用一次。")
                            .font(.caption).foregroundStyle(LinkTheme.muted)
                    }
                    }
                    if let error = model.error { Label(error, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(LinkTheme.danger).fixedSize(horizontal: false, vertical: true) }
                }.padding(24).frame(maxWidth: 560).frame(maxWidth: .infinity)
            }
            .background(LinkTheme.canvas)
            .navigationTitle("连接设备").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") {
                        model.pairingCandidate = nil
                        model.pushBindCandidate = nil
                        model.pushBindSuccessMessage = nil
                        model.pairingInput = ""
                        dismiss()
                    }.disabled(model.pairing || model.pushBinding)
                }
            }
            .interactiveDismissDisabled(model.pairing || model.pushBinding)
            .sheet(isPresented: $camera) {
                NavigationStack {
                    QRScanner { value in camera = false; Task { await model.pair(value) } }
                        .navigationTitle("扫描配对二维码").navigationBarTitleDisplayMode(.inline)
                        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { camera = false } } }
                }
            }
        }
    }
}

struct QRScanner: UIViewControllerRepresentable {
    var onValue: (String) -> Void
    func makeUIViewController(context: Context) -> ScannerController { ScannerController(onValue: onValue) }
    func updateUIViewController(_ uiViewController: ScannerController, context: Context) {}
}
final class ScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let session = AVCaptureSession()
    private var layer: AVCaptureVideoPreviewLayer?
    private var rotationCoordinator: AVCaptureDevice.RotationCoordinator?
    private var rotationObservation: NSKeyValueObservation?
    private var scanned = false
    private var onValue: (String) -> Void
    init(onValue: @escaping (String) -> Void) { self.onValue = onValue; super.init(nibName: nil, bundle: nil) }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }
    override func viewDidLoad() {
        super.viewDidLoad(); view.backgroundColor = .black
        AVCaptureDevice.requestAccess(for: .video) { [weak self] allowed in
            DispatchQueue.main.async { if allowed { self?.configure() } else { self?.showPermission() } }
        }
    }
    private func configure() {
        guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera), session.canAddInput(input) else { showPermission(); return }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return }
        session.addOutput(output); output.setMetadataObjectsDelegate(self, queue: .main); output.metadataObjectTypes = [.qr]
        let preview = AVCaptureVideoPreviewLayer(session: session); preview.videoGravity = .resizeAspectFill
        view.layer.addSublayer(preview); layer = preview; preview.frame = view.bounds
        let coordinator = AVCaptureDevice.RotationCoordinator(device: camera, previewLayer: preview)
        rotationCoordinator = coordinator
        rotationObservation = coordinator.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.initial, .new]) { [weak self] _, _ in
            // AVFoundation delivers rotation-coordinator updates on the main queue.
            self?.updatePreviewRotation()
        }
        DispatchQueue.global(qos: .userInitiated).async { [session] in session.startRunning() }
    }
    private func updatePreviewRotation() {
        guard let coordinator = rotationCoordinator, let connection = layer?.connection else { return }
        let angle = coordinator.videoRotationAngleForHorizonLevelPreview
        guard connection.isVideoRotationAngleSupported(angle) else { return }
        connection.videoRotationAngle = angle
    }
    private func showPermission() {
        let label = UILabel(); label.text = "未开启相机。\n返回后也可以粘贴配对链接。"; label.numberOfLines = 0
        label.textColor = .white; label.textAlignment = .center; label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label); NSLayoutConstraint.activate([label.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24), label.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24), label.centerYAnchor.constraint(equalTo: view.centerYAnchor)])
    }
    override func viewDidLayoutSubviews() { super.viewDidLayoutSubviews(); layer?.frame = view.bounds; updatePreviewRotation() }
    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in self?.updatePreviewRotation() }
    }
    override func viewDidDisappear(_ animated: Bool) { super.viewDidDisappear(animated); DispatchQueue.global(qos: .userInitiated).async { [session] in session.stopRunning() } }
    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard !scanned,
              let value = (metadataObjects.first as? AVMetadataMachineReadableCodeObject)?.stringValue,
              value.hasPrefix("opllink://pair?") || value.hasPrefix("opllink://push-bind?") else { return }
        scanned = true; onValue(value)
    }
}
