import React, { useEffect } from 'react'
import { Form } from 'antd'
import { YakitModal } from '@/components/yakitUI/YakitModal/YakitModal'
import { YakitButton } from '@/components/yakitUI/YakitButton/YakitButton'
import { YakitInput } from '@/components/yakitUI/YakitInput/YakitInput'
import { YakitAutoComplete } from '@/components/yakitUI/YakitAutoComplete/YakitAutoComplete'
import { useI18nNamespaces } from '@/i18n/useI18nNamespaces'
import type { InputHTTPHeaderFormProps } from '@/pages/mitm/MITMRule/MITMRuleType'
import type { HTTPHeader } from '@/pages/mitm/MITMContentReplacerHeaderOperator'

export const InputHTTPHeaderForm: React.FC<InputHTTPHeaderFormProps> = React.memo((props) => {
  const { visible, setVisible, onSave, initFormVal, updateIndex } = props
  const { t } = useI18nNamespaces(['mitm', 'yakitUi'])
  const [form] = Form.useForm()

  useEffect(() => {
    if (visible) {
      if (initFormVal !== undefined) {
        form.setFieldsValue(initFormVal)
      } else {
        form.resetFields()
      }
    }
  }, [visible])
  return (
    <YakitModal
      title={t('InputHTTPHeaderForm.enter_new_http_header')}
      open={visible}
      onCancel={() => setVisible(false)}
      footer={null}
      closable={true}
      bodyStyle={{ padding: 0 }}
      destroyOnHidden={true}
    >
      <Form
        labelCol={{ span: 5 }}
        wrapperCol={{ span: 14 }}
        onFinish={(val: HTTPHeader) => {
          onSave(val, updateIndex)
          setVisible(false)
          form.resetFields()
        }}
        form={form}
        style={{ padding: '24px 16px' }}
      >
        <Form.Item
          label="HTTP Header"
          name="Header"
          rules={[{ required: true, message: t('YakitForm.requiredField') }]}
        >
          <YakitAutoComplete
            options={[
              'Authorization',
              'Accept',
              'Accept-Charset',
              'Accept-Encoding',
              'Accept-Language',
              'Accept-Ranges',
              'Cache-Control',
              'Cc',
              'Connection',
              'Content-Id',
              'Content-Language',
              'Content-Length',
              'Content-Transfer-Encoding',
              'Content-Type',
              'Cookie',
              'Date',
              'Dkim-Signature',
              'Etag',
              'Expires',
              'From',
              'Host',
              'If-Modified-Since',
              'If-None-Match',
              'In-Reply-To',
              'Last-Modified',
              'Location',
              'Message-Id',
              'Mime-Version',
              'Pragma',
              'Received',
              'Return-Path',
              'Server',
              'Set-Cookie',
              'Subject',
              'To',
              'User-Agent',
              'X-Forwarded-For',
              'Via',
              'X-Imforwards',
              'X-Powered-By',
              'X-Requested-With',
            ].map((ele) => ({ value: ele, label: ele }))}
            filterOption={(inputValue, option) => {
              if (option?.value && typeof option?.value === 'string') {
                return option?.value?.toUpperCase().indexOf(inputValue.toUpperCase()) !== -1
              }
              return false
            }}
            size="middle"
          />
        </Form.Item>

        <Form.Item label="HTTP Value" name="Value">
          <YakitInput />
        </Form.Item>
        <Form.Item colon={false} label={' '}>
          <YakitButton type="primary" htmlType="submit">
            {t('InputHTTPHeaderForm.set_this_header')}
          </YakitButton>
        </Form.Item>
      </Form>
    </YakitModal>
  )
})
