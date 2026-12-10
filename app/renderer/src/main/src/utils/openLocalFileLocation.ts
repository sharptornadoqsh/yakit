import type { APIFunc } from '@/apiUtils/type'
import { yakitNotify } from './notification'
import { openABSFileLocated } from './openWebsite'

export const onOpenLocalFileByPath: APIFunc<string, boolean> = (path, hiddenError) => {
  return new Promise((resolve, reject) => {
    window
      .require('electron')
      .ipcRenderer.invoke('is-file-exists', path)
      .then((flag: boolean) => {
        if (flag) {
          openABSFileLocated(path)
        } else {
          if (!hiddenError) yakitNotify('error', `目标文件已不存在`)
        }
        resolve(flag)
      })
      .catch((error) => {
        if (!hiddenError) yakitNotify('error', `目标文件已不存在${error}`)
        reject(error)
      })
  })
}
