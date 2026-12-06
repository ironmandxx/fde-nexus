# 单实例 HTTPS 接入

使用同一 DNS 主机名的两个 HTTPS 端口。例子中 Nexus 为 `https://nexus.example.org`，已有 LoopForge 为 `https://nexus.example.org:8443`。用户只在 LoopForge 原生页面登录。会话 Cookie 按浏览器主机共享，Nexus 与原生 UI 保持独立 Origin。不要在该主机名的其他端口上运行不可信应用。

1. 在原生 LoopForge 配置其公开地址和 HTTPS 安全 Cookie。原生可用预览需继续配置对应的预览公开地址，按部署版预览策略指定。代理应保留 LoopForge 的 Host 和 HTTPS 协议来源。外层只开放这两个 HTTPS 端口。Docker API、数据库和两个 HTTP 后端无需对外开放。
2. 复制 [Caddyfile.example](Caddyfile.example)，替换示例名及后端端口。LoopForge 原生端口例如 `8090`。Nexus 绑定在反代机器的回环接口，保留公网 Host，关闭 SSE 缓冲。Caddy 可自动申请受客户端信任的证书。自管 CA 时，将它导入用户浏览器并通过 `--loopforge-ca` 指定 CA 公钥链，Python 会检查证书、有效期与主机名。
3. 运行 `npm --prefix v3 ci` 后启动：

```sh
python3 -B v3/server.py --port 4205 \
  --loopforge-url https://nexus.example.org:8443 \
  --public-url https://nexus.example.org
```

`--loopforge-url` 同时决定浏览器的原生跳转与后端代理上游，接受 HTTPS Origin。`--public-url` 校验传给 Nexus 的 Host。两个地址须同主机名、端口不同。外部模式使用空的个人回执索引和本地阶段映射。应用自身和上游服务可独立升级或重启，升级后应重做端到端验证。

4. 打开 Nexus 后按「登录 LoopForge」。登录完成返回并刷新，选择项目、查看一次 Run、实时跟随，再从项目成果区打开原生预览或下载。Nexus 对用户 Cookie 只转发 `agentflow_user`，不随其他别名或重定向转发。下载和完整预览由上游原生站点发给浏览器。

常见问题：一直显示待登录时，先确认两个 URL 的主机名完全一致、均为 HTTPS，Cookie 的 Domain/Path 与实际主机匹配。显示接口不兼容时，确认上游有效的认证返回及 Capabilities，避免用登录页的 HTML 代替 API JSON。掉线时界面保留可追踪的项目上下文并回退定时读取。预览、生成和审批权限由 LoopForge 独立判断。
