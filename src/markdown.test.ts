import { assert, test } from 'orca/testing'
import { issueMarkdown } from './markdown.mjs'

const origin = 'https://erda.cloud/terminus/dop/projects/42/issues/all'

test('formats headings, text, tables, code and private screenshot placeholders', () => {
  const html = issueMarkdown('## 描述\n\n**重点**\n\n- `检查`\n\n| 项 | 值 |\n| - | - |\n| A | B |\n\n![截图](/api/files/file-1)', origin)
  for (const fragment of ['<h2>描述</h2>', '<strong>重点</strong>', '<li>', '<code>检查</code>', '<table>', 'data-image-id="file-1"']) {
    assert.ok(html.includes(fragment), fragment)
  }
})

test('does not render active HTML, unsafe protocols or remote images', () => {
  const html = issueMarkdown('<iframe src="https://test.invalid"></iframe>\n\n[bad](javascript:alert%281%29)\n\n![外链](https://test.invalid/a.png)\n\n[原单](/help)', origin)
  assert.ok(!/<iframe|javascript:|<img/.test(html))
  assert.ok(html.includes('https://erda.cloud/help'))
})
