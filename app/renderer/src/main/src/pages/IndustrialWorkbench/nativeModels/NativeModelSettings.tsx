import '@ant-design/v5-patch-for-react-19'
import 'antd/dist/reset.css'
import '@/theme/yakit.scss'
import '@/theme/componentsTheme/formItemHelp.css'
import { Suspense } from 'react'
import { ConfigProvider } from 'antd'
import type { Root } from 'react-dom/client'
import { AIModelSettings } from '@/pages/settings/settingsContent/aiModel/AIModelSettings'
import { YakitAntdProvider } from '@/theme/antdTheme'
import { NotificationProvider } from '@/utils/notification'

export function renderNativeSettings(root: Root) {
  ConfigProvider.config({ holderRender: (node) => <YakitAntdProvider>{node}</YakitAntdProvider> })
  root.render(
    <YakitAntdProvider>
      <NotificationProvider>
        <Suspense fallback={<p>正在打开 Memfit 模型设置…</p>}>
          <main style={{ height: '100dvh', overflow: 'auto', padding: '20px 28px' }}>
            <p>
              已在同一引擎配置的模型可直接使用。OpenAI 兼容服务给的是 <code>/v1</code> 基础地址时，填在高级配置的{' '}
              <b>BaseURL</b>，保持“启用 Endpoint”关闭。开启 Endpoint 时请填写完整接口路径。
            </p>
            <AIModelSettings apiServicesOnly />
          </main>
        </Suspense>
      </NotificationProvider>
    </YakitAntdProvider>,
  )
}
