import { createRoot } from 'react-dom/client'
import IndustrialWorkbench from './IndustrialWorkbench'

const root = document.getElementById('root')
if (!root) throw new Error('缺少工控工作台挂载节点')
const app = createRoot(root)
if (window.industrialDesktop) {
  app.render(<p>正在连接本次工艺任务的知识引擎…</p>)
  window.industrialDesktop.onConnected(() => app.render(<IndustrialWorkbench />))
  window.industrialDesktop.ready()
} else {
  app.render(<IndustrialWorkbench />)
}
