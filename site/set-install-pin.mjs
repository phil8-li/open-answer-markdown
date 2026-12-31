// Set the commit in the install addresses of the README, for npm and for Swift. The setup page takes it from there.
//   node site/set-install-pin.mjs <40-character commit id>
//   node site/set-install-pin.mjs --check [readme-path]      both addresses name the same commit
import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const README = new URL('../README.md', import.meta.url)
const NPM_ADDRESS = /codeload\.github\.com\/phil8-li\/open-answer-markdown\/tar\.gz\/([0-9a-f]{40})/g
const SWIFT_ADDRESS = /open-answer-markdown\.git", revision: "([0-9a-f]{40})"/g
const ADDRESS = /(codeload\.github\.com\/phil8-li\/open-answer-markdown\/tar\.gz\/|open-answer-markdown\.git", revision: ")([0-9a-f]{40})/g

/** Parse and verify the npm and Swift install commit pins from README text. */
export function parseInstallPins(text) {
  const npmPins = [...text.matchAll(NPM_ADDRESS)].map(match => match[1])
  const swiftPins = [...text.matchAll(SWIFT_ADDRESS)].map(match => match[1])
  if (npmPins.length !== 1 || swiftPins.length !== 1 || npmPins[0] !== swiftPins[0]) {
    throw new Error(
      `README.md needs one npm codeload address and one Swift revision with the same 40-char commit, found npm=[${npmPins.join(', ')}] swift=[${swiftPins.join(', ')}]`,
    )
  }
  return { pin: npmPins[0], npmPin: npmPins[0], swiftPin: swiftPins[0] }
}

/** The commit that the README installs. */
export function installPin(readmePath = README) {
  return parseInstallPins(readFileSync(readmePath, 'utf8')).pin
}

function isEntrypoint(metaUrl) {
  if (!process.argv[1]) return false
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(metaUrl))
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(metaUrl)
  }
}

if (isEntrypoint(import.meta.url)) {
  const [argument, targetPath] = process.argv.slice(2)
  if (/^[0-9a-f]{40}$/.test(argument ?? '')) {
    installPin()
    writeFileSync(README, readFileSync(README, 'utf8').replace(ADDRESS, `$1${argument}`))
    execFileSync(process.execPath, [fileURLToPath(new URL('aeo-gen.mjs', import.meta.url))], { stdio: 'inherit' })
    console.log(`Install address: ${installPin()}`)
  } else if (argument === '--check') {
    console.log(`Install address: ${installPin(targetPath ? resolve(targetPath) : README)}`)
  } else {
    console.error('Usage: node site/set-install-pin.mjs <40-character commit id> | --check [readme-path]')
    process.exit(2)
  }
}
