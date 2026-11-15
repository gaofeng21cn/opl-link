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
                        Text("把电脑连接到手机").font(.title.bold())
                        Text("在电脑 OPL App 的设置中打开「连接手机」，生成配对二维码。")
                            .font(.body).foregroundStyle(LinkTheme.muted).fixedSize(horizontal: false, vertical: true)
                    }
                    Button { camera = true } label: { Label("扫描电脑上的二维码", systemImage: "camera").frame(maxWidth: .infinity).padding(.vertical, 7) }
                        .buttonStyle(.borderedProminent).foregroundStyle(LinkTheme.onAccent).controlSize(.large).buttonBorderShape(.capsule)
                    Divider().padding(.vertical, 4)
                    VStack(alignment: .leading, spacing: 10) {
                        Text("也可以粘贴配对链接").font(.headline)
                        TextField("opllink://pair?…", text: $model.pairingInput, axis: .vertical)
                            .textInputAutocapitalization(.never).autocorrectionDisabled().lineLimit(2...4)
                            .padding(14).background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: 14))
                            .privacySensitive().accessibilityIdentifier("pairingLink")
                        Button { Task { await model.pair(model.pairingInput) } } label: {
                            HStack { if model.connecting { ProgressView() }; Text("连接电脑").frame(maxWidth: .infinity) }.padding(.vertical, 7)
                        }.buttonStyle(.bordered).controlSize(.large).disabled(model.connecting || model.pairingInput.isEmpty)
                        Text("配对二维码两分钟内有效，只能使用一次。")
                            .font(.caption).foregroundStyle(LinkTheme.muted)
                    }
                    if let error = model.error { Label(error, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true) }
                }.padding(24).frame(maxWidth: 560).frame(maxWidth: .infinity)
            }
            .background(LinkTheme.canvas)
            .navigationTitle("连接电脑").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } } }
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
        DispatchQueue.global(qos: .userInitiated).async { [session] in session.startRunning() }
    }
    private func showPermission() {
        let label = UILabel(); label.text = "未开启相机。\n返回后也可以粘贴配对链接。"; label.numberOfLines = 0
        label.textColor = .white; label.textAlignment = .center; label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label); NSLayoutConstraint.activate([label.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24), label.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24), label.centerYAnchor.constraint(equalTo: view.centerYAnchor)])
    }
    override func viewDidLayoutSubviews() { super.viewDidLayoutSubviews(); layer?.frame = view.bounds }
    override func viewDidDisappear(_ animated: Bool) { super.viewDidDisappear(animated); DispatchQueue.global(qos: .userInitiated).async { [session] in session.stopRunning() } }
    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard !scanned, let value = (metadataObjects.first as? AVMetadataMachineReadableCodeObject)?.stringValue, value.hasPrefix("opllink://pair?") else { return }
        scanned = true; onValue(value)
    }
}
