import { createRoot } from 'react-dom/client'
import '../../../public/theme.css'

const root = document.getElementById('root')
if (!root) throw new Error('缺少工控工作台挂载节点')
const app = createRoot(root)
if (window.industrialModelHost) {
  void import('./nativeModels/bootstrap')
    .then(({ mountModelSettings }) => mountModelSettings(app))
    .catch(() => {
      app.render(<p role="alert">原生模型设置加载失败，请关闭窗口后重试。</p>)
    })
} else {
  const workbench = import('./IndustrialWorkbench')
  const render = () => {
    void workbench.then(({ default: Workbench }) => app.render(<Workbench />))
  }
  if (window.industrialDesktop) {
    app.render(<p>正在连接本次工艺任务的知识引擎…</p>)
    window.industrialDesktop.onConnected(render)
    window.industrialDesktop.ready()
  } else render()
}
