# Speed Lab：隔离的真实浏览器 CUA 性能／准确性夹具

服务仅监听`127.0.0.1:47831`，页面无外部资源。`public/index.html`提供：

- 相同标题的页面重载，用于测试`pace.goto`不能只等标题，还要等内容稳定；
- Like按钮：点击后立即出现进度文字与700ms动画，服务确认延迟由`?delay=毫秒`控制（默认900），用于测试稳定性确认确实等到最终`LIKE CONFIRMED`而不是焦点瞬态；
- Coin按钮：真实打开overlay弹窗，再点击弹窗内Confirm；坐标错误时页面不应变化，必须返回typed timeout，不能假成功。

运行服务：在仓库根执行`node tools/speed-lab/server.mjs`。用独立配置启动已安装Edge（不要复用用户浏览资料）：

```powershell
Start-Process 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' -ArgumentList @('--user-data-dir="C:\Users\OK bandage\Desktop\GitHub\scratch\speed-edge-profile"','--no-first-run','--no-default-browser-check','--disable-sync','--disable-background-networking','--window-size=1100,760','http://127.0.0.1:47831/?delay=900')
```

在宿主官方`cua_run_code`中连接`cua.listApps()`报告的隔离Edge ID，导入安装后的`dist/computer-use/sky-pace.js`，按截图坐标调用`pace.goto/act`并查看返回图像。结束只关闭命令行匹配`speed-edge-profile`的测试进程并停止回环服务。模型服务400时无法用语音端到端驱动，仍可用官方CUA独立验证本地执行/感知层；不得把这种结果冒充模型端到端成绩。

2026-12-19实机记录见[`results/real-edge-2026-12-19.json`](results/real-edge-2026-12-19.json)：导航重载1.535s；延迟确认Like最终正确2.356s；打开弹窗1.196s；错坐标2.989s后正确报告无变化；按观察坐标确认1.266s。真实Edge三态截图OCR无缓存8/8正确、共12.067s；加入同图检测缓存后仍8/8正确、共4.073s（3次冷OCR4.068s＋5次热查询5ms），减少约66.2%。
