# TODO.md — Firefox Shared-Session MCP PoC

## Status

**PoC验收完成** — 全部核心功能已实现并通过验证。

## Completed (验收通过)

### Phase 0: Feasibility gate (F0)
- [x] `geckodriver --connect-existing` 验证通过
- [x] Native backend (extension + host) 可行性验证通过
- [x] ADR-001/002/003 决策记录

### Phase 1: Tabs (F1) — 4/4 parity
- [x] `list_tabs`, `get_active_tab`, `activate_tab`, `open_tab`, `close_tab`
- [x] CSP `connect-src ws://127.0.0.1:8765` 修复
- [x] `tabs.open` await `onUpdated(status=complete)` 语义修复

### Phase 2: Navigation (F2) — 6/6 parity
- [x] `navigate`, `reload`, `go_back`, `go_forward`
- [x] History ops await `onUpdated(complete)` 修复
- [x] Non-http(s) URLs 显式拒绝

### Phase 3: Page Inspection (F3) — 8/8 parity
- [x] `get_page_info`, `get_visible_text`, `get_accessibility_tree`
- [x] DOM/ARIA adapter 复用 PoC 逻辑
- [x] Restricted pages 优雅降级

### Phase 4: Interaction (F4) — 10/10 parity
- [x] `find_elements`, `click`, `type`, `fill`, `press_key`, `scroll`
- [x] 背景侧全局 UID 序列修复（跨 find 碰撞）
- [x] 合成事件（`isTrusted=false`）限制已记录

### Phase 5: Waits + Screenshot + Downloads (F5) — 12/12 parity
- [x] `wait_for_navigation` (事件驱动 + 快速路径)
- [x] `wait_for_element`, `wait_for_dom_change`
- [x] `screenshot` (PNG/JPEG/saveTo, visible tab only)
- [x] `listDownloads` (native-only, 无 Marionette 等价物)

### Infrastructure
- [x] `scripts/stack.sh` — start/stop/status (pid 管理, 配置文件) 
- [x] `scripts/install-esr.sh` — ESR 用户级安装 (SHA256, policies.json)
- [x] 多实例守卫 (`instanceAmbiguous`, `xprop _NET_WM_PID`)
- [x] Orphan-host 自动回收 (120s 静默退出)
- [x] `launch_browser` (agent 启动新 Firefox)
- [x] `browser_status` 显示后端信息
- [x] 会话日志 (`session-log.ts`, JSONL, 敏感信息脱敏)
- [x] Parity 测试套件 (12/12 通过)
- [x] Unit tests (21/21 通过)
- [x] Validation report (Recommendation A)

## Open Issues / Future Work

### Priority: Medium
- [ ] AMO 签名永久安装路径 (当前 ESR 路径用 `policies.json` 绕过)
- [ ] `&lt;all_urls&gt;` 权限提示优化 (窄化为允许列表)
- [ ] `downloads` 上传 API (`downloads.download`)
- [ ] BiDi 事件替代 DOM polling (wait_for_dom_change)
- [ ] 多客户端 reconnect/lock
- [ ] Better snapshot: frames, more ARIA roles

### Priority: Low
- [ ] systemd user unit for persistent host
- [ ] `about:` page access (可能需要 Marionette fallback)
- [ ] Full-page screenshot stitching
- [ ] Shadow DOM support
- [ ] Cross-origin frame input
- [ ] Native AX tree (可能需要 Marionette 或 fork)
- [ ] Clipboard, network API, downloads upload

## Validation Summary

| Metric | Result |
|--------|--------|
| Parity (marionette vs native) | 12/12 |
| Unit tests | 21/21 |
| Live E2E (headless) | 13/13 + 13/13 |
| Manual scenarios | 5/5 |
| Login persistence (quit × 3) | 3/3 |
| Human-agent handoff | 1/1 (×3 pending) |
| Recommendation | A (existing Firefox + MCP bridge sufficient) |
