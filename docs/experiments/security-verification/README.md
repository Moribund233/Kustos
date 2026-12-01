# 漏洞验证脚本

## 目的

对审计发现的 5 个安全问题做可复现验证，区分动态探测（真实 HTTP 请求）与静态代码路径确认。

## 运行

脚本在测试容器里运行（该容器有 `httpx`，且挂载了当前源码与网关可达的网络）：

```bash
# 先同步源码到 WSL 镜像，再在测试容器里运行：
wsl bash -lc "cd ~/kustos/backend && \
  BASE_URL=http://kustos-gateway:8000 \
  docker compose -p kustos --profile test run --rm --no-deps \
  -e BASE_URL test python -u /app/tests/verify_vulns.py" \
  > docs/experiments/security-verification/results.csv
```

## 结果

| 发现 | 类型 | 结果 | 证据 |
|---|---|---|---|
| 登录暴力破解无限流 | 动态 | NOT_VULNERABLE | 20 次失败登录 statuses=[401, 429]，429_count=14 |
| CORS 反射任意 Origin | 动态 | NOT_VULNERABLE | GET /health status=200，恶意 Origin 的 allow-origin 为空 |
| 改密/重置后旧会话仍有效 | 静态 | NOT_VULNERABLE | `email_token_service.py:159` 的 `reset_password` 撤销登录家族 |
| 附件下载不查成员 | 静态 | NOT_VULNERABLE | 上传/下载均校验成员资格 |
| Webhook DNS rebinding | 静态 | NOT_VULNERABLE | `webhook_service.py:664` 投递前重新校验出站 URL |

`results.csv` 由上述命令实际运行生成，`findings` 与证据字段直接取自脚本输出。

## 解释

- 前两项是真实 HTTP 请求的结果：网关对 `/api/v1/auth/login` 按 IP 限流（第 7 次起返回 429），
  CORS 来源白名单只回显已批准来源，恶意 Origin 不会收到 `Access-Control-Allow-Origin`。
- 后三项通过静态解析函数体确认防护代码存在。要证明端到端防护有效还需要额外条件：
  改密后旧 token 被拒、被移出房间后旧附件 URL 失效、可控 DNS 重解析到内网时 Webhook 放弃投递。
  解读时如实区分“防护代码存在”与“已端到端验证”。
- 静态检查按函数边界取整个函数体（到下一个顶层 `def`/`class`/装饰器为止），
  不依赖固定字符窗口，避免函数体变长后关键调用被漏检。
