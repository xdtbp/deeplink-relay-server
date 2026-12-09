/**
 * 中继对外展示的身份（名称 / 头像）。
 *
 * 客户端通过 `/api/v1/relay/info`、`/api/v1/auth/me`、`/web/state` 拿到的是这里解析出的结果：
 *   - local：本机设置里的名称与头像地址
 *   - dsh:<id>：DSH 账号的昵称与头像（profile.name / profile.avatar）
 *   - dsweb:<id>：DS 网页账号的备注名（网页接口不提供头像，客户端会退回首字母）
 *
 * 存储：settings 表 `identity`，形如 { source, name, avatar }。
 */
import { config } from './config.mjs'

const KEY = 'identity'
const MAX_NAME = 40
const MAX_AVATAR = 2000

const cleanText = (value, max) => String(value ?? '').trim().slice(0, max)

export const readIdentitySettings = (store) => {
  let data = {}
  try {
    data = JSON.parse(store.getSetting(KEY) || '{}') || {}
  } catch {
    data = {}
  }
  const source = String(data.source ?? 'local')
  return {
    source: source || 'local',
    name: cleanText(data.name, MAX_NAME),
    avatar: cleanText(data.avatar, MAX_AVATAR),
  }
}

export const writeIdentitySettings = (store, patch = {}) => {
  const current = readIdentitySettings(store)
  const next = {
    source: patch.source === undefined ? current.source : String(patch.source || 'local').slice(0, 80),
    name: patch.name === undefined ? current.name : cleanText(patch.name, MAX_NAME),
    avatar: patch.avatar === undefined ? current.avatar : cleanText(patch.avatar, MAX_AVATAR),
  }
  store.setSetting(KEY, JSON.stringify(next))
  return next
}

const dshProfile = (row) => {
  try {
    return JSON.parse(row?.profile || '{}') || {}
  } catch {
    return {}
  }
}

/** 把配置解析成实际要展示的名称与头像 */
export const resolveIdentity = (store, userId) => {
  const settings = readIdentitySettings(store)
  const relayName = store.getSetting('relayName', config.name)
  const source = settings.source

  if (source.startsWith('dsh:')) {
    const row = store.getDsh(userId, source.slice(4))
    if (row) {
      const profile = dshProfile(row)
      return {
        source,
        name: cleanText(profile.name, MAX_NAME) || row.name || relayName,
        avatar: cleanText(profile.avatar, MAX_AVATAR),
        kind: 'dsh',
      }
    }
  }
  if (source.startsWith('dsweb:')) {
    const row = store.getDsWebAccount(userId, source.slice(6))
    if (row) {
      return {
        source,
        name: cleanText(row.label, MAX_NAME) || cleanText(row.account, MAX_NAME) || relayName,
        // DS 网页账号没有公开头像，交给客户端用首字母
        avatar: '',
        kind: 'dsweb',
      }
    }
  }
  return {
    source: 'local',
    name: settings.name || relayName,
    avatar: settings.avatar,
    kind: 'local',
  }
}

/** 公开接口（relay/info）用：单账号部署下取唯一管理员作为身份归属 */
export const resolvePublicIdentity = (store) => {
  const users = store.listUsers()
  const owner = users.find((row) => row.is_admin) ?? users[0]
  if (owner) return resolveIdentity(store, owner.id)
  const settings = readIdentitySettings(store)
  return {
    source: 'local',
    name: settings.name || store.getSetting('relayName', config.name),
    avatar: settings.avatar,
    kind: 'local',
  }
}

/** 给 WebUI 的切换选项 */
export const identityOptions = (store, userId) => {
  const settings = readIdentitySettings(store)
  const relayName = store.getSetting('relayName', config.name)
  const options = [{
    value: 'local',
    label: '本地',
    name: settings.name || relayName,
    avatar: settings.avatar,
    detail: '使用本机设置的名称与头像',
  }]
  for (const row of store.listDsh(userId)) {
    const profile = dshProfile(row)
    options.push({
      value: 'dsh:' + row.id,
      label: profile.name || row.name || 'DSH 账号',
      name: profile.name || row.name || '',
      avatar: profile.avatar || '',
      detail: 'DSH 账号',
    })
  }
  for (const row of store.listDsWebAccounts(userId)) {
    options.push({
      value: 'dsweb:' + row.id,
      label: row.label || row.account || 'DS 账号',
      name: row.label || row.account || '',
      avatar: '',
      detail: 'DS 网页账号',
    })
  }
  return { options, identity: resolveIdentity(store, userId), settings }
}
