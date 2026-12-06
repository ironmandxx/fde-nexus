# FDE Nexus

Nexus 通过 LoopForge 构建实时三维项目星图。它读取项目、需求、工作流运行与原生交付证据。登录、运行、审批、预览、下载继续由 LoopForge 提供。

## 安装与启动

需要 Python 3.12+、Node.js 22+ 与 npm；使用最新支持 WebGL2 的 Edge 或 Chrome。安装只需要 Node 依赖，Python 服务使用标准库。

```sh
npm --prefix v3 ci
python3 -B v3/server.py
```

本机默认打开 `http://127.0.0.1:4205/`，连接同一浏览器主机 `http://127.0.0.1:8090` 的 LoopForge。Windows 可将 `python3` 换成 `py`。空环境需要另行部署 LoopForge；`/?demo=1` 是样本视图。外部实例使用 [HTTPS 接入说明](INTEGRATION.md) 和 [Caddy 配置示例](Caddyfile.example)。

## 自动测试

在候选目录运行：

```sh
python3 -B -m unittest discover -s v3 -p 'test_*.py'
node --test v3/verify-projection.mjs v3/verify-results.mjs v3/verify-stability.mjs v3/verify-appearance.mjs
```

当前基线只声明 LoopForge `0.4.3`，单实例和同主机名 HTTPS 拓扑。阶段、验证、降级和限制见 [接口与架构](ARCHITECTURE.md)，证据类型见 [发布前验证](VALIDATION.md)。

项目采用 [MIT 许可证](LICENSE)。依赖归属见 [第三方声明](THIRD_PARTY_NOTICES.md)。发布文件见 [清单](MANIFEST.txt)。
