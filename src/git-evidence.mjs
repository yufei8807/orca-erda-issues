import { execFile } from 'node:child_process'

export function readGit(repo, args, signal) {
  return new Promise((resolve, reject) => {
    execFile('git', ['--no-optional-locks', '-C', repo, ...args], { encoding: 'utf8', signal, timeout: 5000,
      maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' } },
    (error, stdout) => {
      if (!error || (args[0] === 'grep' && error.code === 1)) resolve(stdout)
      else reject(new Error('Git 证据读取失败'))
    })
  })
}
