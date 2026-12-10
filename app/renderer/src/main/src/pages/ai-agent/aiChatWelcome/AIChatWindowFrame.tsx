import { forwardRef, type ReactNode } from 'react'
import { Flex } from 'antd'
import classNames from 'classnames'
import styles from './AIChatWelcome.module.scss'

type Props = {
  title: ReactNode
  suggestions: ReactNode
  composer: ReactNode
  transcript?: ReactNode
  backdrop?: ReactNode
  compact?: boolean
}
// 场景只提供推荐项、内容和操作；窗口结构与尺寸规则由 Memfit 统一维护。
export const AIChatWindowFrame = forwardRef<HTMLDivElement, Props>(
  ({ title, suggestions, composer, transcript, backdrop, compact }, ref) => (
    <div className={styles['ai-chat-welcome-wrapper']} ref={ref}>
      {backdrop}
      <div className={styles['welcome-scroll']}>
        <div className={classNames(styles['input-wrapper'], { [styles['input-wrapper-compact']]: compact })}>
          {transcript ?? (
            <Flex className={styles['input-heard']} align="center" vertical gap={16}>
              <div className={styles.title}>{title}</div>
              <Flex vertical gap={12} className={styles['welcome-tips-block']}>
                {suggestions}
              </Flex>
            </Flex>
          )}
          <div className={styles['input-body-wrapper']}>
            <div className={styles['input-panel']} data-ai-ripple-disabled>
              {composer}
            </div>
          </div>
        </div>
      </div>
    </div>
  ),
)
