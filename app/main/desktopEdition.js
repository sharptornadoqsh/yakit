const { app } = require('electron')

// 安装态以包身份为准；开发启动时 Electron 仍然读取根包名。
function isNewMemfit() {
  const name = app.getName?.()
  return (
    name === 'NewMemfit' || name === 'new-memfit' || (!app.isPackaged && process.env.YAKIT_EDITION === 'new-memfit')
  )
}

function assertClientUpdateAvailable() {
  if (isNewMemfit()) throw new Error('工控版请使用专属安装包更新。')
}

// 启动和修复必须指向同一数据库；工控版不能因旧版连接页的参数而改用其他产品的数据。
function getEngineDatabaseEnv(edition) {
  if (isNewMemfit()) return { YAK_DEFAULT_PROJECT_DATABASE_NAME: 'default-new-memfit.db' }
  if (edition === 'memfit') return { YAK_DEFAULT_PROJECT_DATABASE_NAME: 'default-memfit.db' }
  if (edition === 'irify') {
    return {
      YAK_DEFAULT_PROFILE_DATABASE_NAME: 'irify-profile-rule.db',
      YAK_DEFAULT_PROJECT_DATABASE_NAME: 'default-irify.db',
      SSA_DATABASE_RAW: 'default-yakssa.db',
    }
  }
  return {}
}

module.exports = { isNewMemfit, assertClientUpdateAvailable, getEngineDatabaseEnv }
