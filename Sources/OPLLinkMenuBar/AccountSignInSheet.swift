#if os(macOS)
import SwiftUI

struct AccountSignInCard: View {
    @ObservedObject var store: MenuBarStore

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let _ = store.pending2FAToken {
                Text("输入双重认证（2FA）验证码")
                    .font(.caption.weight(.medium))
                TextField("6 位验证码", text: $store.totpCodeInput)
                    .textFieldStyle(.roundedBorder)
                    .controlSize(.small)
                HStack(spacing: 8) {
                    Button("验证并完成连接") {
                        store.submitSignIn()
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(MacLinkTheme.accent)
                    .controlSize(.small)
                    .disabled(store.isMutating)

                    Button("取消") {
                        store.resetSignInForm()
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
            } else {
                Text("登录 OPL 账号后，登录同一账号的手机即可自动发现这台电脑。")
                    .font(.caption)
                    .foregroundStyle(MacLinkTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)

                TextField("邮箱", text: $store.emailInput)
                    .textFieldStyle(.roundedBorder)
                    .controlSize(.small)
                SecureField("密码", text: $store.passwordInput)
                    .textFieldStyle(.roundedBorder)
                    .controlSize(.small)
                    .onSubmit { store.submitSignIn() }

                HStack(spacing: 6) {
                    Button("登录并连接") {
                        store.submitSignIn()
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(MacLinkTheme.accent)
                    .controlSize(.small)
                    .disabled(store.isMutating)

                    Button("账号中心") {
                        store.openGatewayPortal()
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)

                    Spacer()
                    Button("取消") {
                        store.resetSignInForm()
                    }
                    .buttonStyle(.borderless)
                    .controlSize(.small)
                }
            }
        }
        .padding(10)
        .background(MacLinkTheme.inset, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}
#endif
