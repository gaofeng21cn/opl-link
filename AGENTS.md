# OPL Link

始终用中文沟通。当前任务、产品合同与真实实现决定范围和事实。源码 SSOT 在远端 canonical main；本地测试、分支和模拟器不等同于发布。

## Owner 边界

- `one-person-lab-app/contracts/app-remote-companion.json` 与 `app-remote-companion-wire.json` 持有跨端产品和 wire authority。本仓只持有原生 iOS / iPadOS 客户端及其体验文档。
- `opl-studio` 持有 `/api/link`、桌面配对设置与设备授权，并复用同一 `opl-codex-native` / Codex App Server。手机不启动 runtime、不另存历史真相、不管理模型凭据或 Package 生命周期。
- 当前路线是 HTTPS JSON + SSE，无独立 Connector、Ably、腾讯 IM、Worker、Go 服务、provider cohort 或自动 fallback。旧路线只从 Git 历史追溯，不恢复为运行路径。

## 实现

- 最低 iOS 17，SwiftUI 原生交互。`project.yml` 是 XcodeGen 工程来源；更改后生成工程并提交锁定的 SwiftPM 版本。
- 每个异步回调绑定连接 epoch 和确切客户端，涉及会话时检查 thread selection。SSE 无 cursor 的 delta 触发 canonical reread，不能和恢复快照重复追加。
- 正常构建只接受系统信任 HTTPS，拒绝全部 redirect。Debug loopback HTTP 必须显式开关，不能扩展到普通 LAN。
- 凭据只进 Keychain；草稿/置顶使用受保护文件。无离线命令队列，未知 mutation 结果不自动重试。审批不扩大 owner 可用动作；文件允许前必须取得精确请求对应的完整可读 diff。
- 保留系统 Dynamic Type、VoiceOver、浅深色和 iPad 分栏。设计参考用于体验，不代表复制第三方源码。

## 文档与验证

`docs/product.md` 持有产品体验，`PRODUCT.md` 为入口；`DESIGN.md` 持有设计规则；`docs/architecture.md` 持有实现与同步；`docs/delivery-plan.md` 区分源码、模拟器、真实 Host、真机和分发。跨端合同链接原 owner，不复制平行 truth。

实现改动运行 `npm test` 与相应未签名模拟器构建，改变交互时运行受影响 UI test 并查看实际截图。临时构建与结果放 `/tmp` 或机器缓存，不写入 Git。CI 只做源码测试和模拟器构建，不发布。对外 commit / PR / Issue 新文本使用英文。
