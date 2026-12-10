import { memo, forwardRef, type HTMLAttributes, type Ref, type ReactNode, type RefAttributes } from 'react'
import { Input } from 'antd'
import type { TextAreaRef } from 'antd/lib/input/TextArea'
import type { QSInputTextareaProps } from './type'
import classNames from 'classnames'
import InputSummaryRow from './InputSummaryRow/InputSummaryRow'
import styles from './template.module.scss'

export const QSInputTextarea: React.FC<QSInputTextareaProps & RefAttributes<TextAreaRef>> = memo(
  forwardRef((props, ref: Ref<TextAreaRef>) => {
    const { className, ...rest } = props

    return (
      <Input.TextArea
        {...rest}
        ref={ref}
        className={classNames(styles['qs-input-textarea'], className)}
        variant="borderless"
        autoSize={true}
      />
    )
  }),
)

type Props = {
  footerRef?: Ref<HTMLDivElement>
  onEditorClick?: HTMLAttributes<HTMLDivElement>['onClick']
  onEditorKeyDown?: HTMLAttributes<HTMLDivElement>['onKeyDown']
  summary: ReactNode
  editor: ReactNode
  controls: ReactNode
  status?: ReactNode
  actions: ReactNode
}
export function AIChatInputFrame({
  footerRef,
  onEditorClick,
  onEditorKeyDown,
  summary,
  editor,
  controls,
  status,
  actions,
}: Props) {
  return (
    <>
      <InputSummaryRow>{summary}</InputSummaryRow>
      <div className={styles['textarea-wrapper']} onClick={onEditorClick} onKeyDown={onEditorKeyDown}>
        {editor}
        <div className={styles.footer} data-ai-input-footer>
          <div className={styles['footer-left']} ref={footerRef}>
            {controls}
          </div>
          <div className={styles['footer-right']}>
            <div className={styles['footer-status-items']}>{status}</div>
            {actions}
          </div>
        </div>
      </div>
    </>
  )
}
