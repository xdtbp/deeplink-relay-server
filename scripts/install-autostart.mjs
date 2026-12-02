/**
 * 开机自启安装/卸载（Windows 启动文件夹方式）。
 *
 * 原理：往当前用户的「启动」文件夹写一个 1 行 vbs，登录时以无窗口方式运行
 * 根目录下的 启动-无窗口.vbs（它负责拉起 node src/server.mjs 并写 data/relay.pid）。
 * 不需要管理员权限，不依赖 schtasks；卸载即删除该文件。
 *
 * 用法：
 *   node scripts/install-autostart.mjs            安装（重复执行会覆盖）
 *   node scripts/install-autostart.mjs --remove   卸载
 *   node scripts/install-autostart.mjs --status   查看状态
 *
 * Linux 服务器用 systemd，示例见 README「快速配置」。
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptsDir = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(scriptsDir)
const LINK_NAME = 'deeplink-relay-autostart.vbs'
const args = process.argv.slice(2)
const remove = args.includes('--remove') || args.includes('-r')
const status = args.includes('--status')

const startupDir =
  process.platform === 'win32' && process.env.APPDATA
    ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
    : null
const linkPath = startupDir ? path.join(startupDir, LINK_NAME) : null

const findStartVbs = () => {
  const files = readdirSync(root).filter((name) => name.toLowerCase().endsWith('.vbs'))
  const stop = files.find((name) => /关闭|stop|shutdown/i.test(name))
  return files.find((name) => name !== stop) ?? null
}

if (process.platform !== 'win32') {
  console.log('此脚本仅适用于 Windows；Linux 服务器请使用 systemd，示例见 README。')
  process.exit(0)
}
if (!startupDir) {
  console.log('找不到用户启动文件夹（APPDATA 未设置）')
  process.exit(1)
}

if (status) {
  console.log(existsSync(linkPath) ? `已安装：${linkPath}` : '未安装')
  process.exit(0)
}

if (remove) {
  if (!existsSync(linkPath)) {
    console.log('本来就没有安装')
    process.exit(0)
  }
  rmSync(linkPath, { force: true })
  console.log(`已卸载：${linkPath} 已删除`)
  process.exit(0)
}

const vbs = findStartVbs()
if (!vbs) {
  console.log('没有在根目录找到启动用 .vbs（需要 启动-无窗口.vbs）')
  process.exit(1)
}
const target = path.join(root, vbs)
// 窗口样式 0 = 隐藏；第三个参数 False = 不等待脚本结束
const content = `CreateObject("WScript.Shell").Run """${target}""", 0, False\r\n`
// 必须带 BOM 的 UTF-16LE：路径含中文，UTF-8 无 BOM 会被 WSH 按系统 ANSI 解读成乱码
writeFileSync(linkPath, Buffer.from('\ufeff' + content, 'utf16le'))
console.log(
  `已注册开机自启：\n  启动项：${linkPath}\n  指向：${target}\n  触发：当前用户登录时（无窗口）\n  卸载：node scripts/install-autostart.mjs --remove`
)
console.log(`\n内容：\n${readFileSync(linkPath, 'utf16le').trim()}`)
