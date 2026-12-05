import assert from 'node:assert/strict'
import test from 'node:test'
import { readAiReply } from '../src/ai-reply-stream.ts'

const encoder = new TextEncoder()
const event = content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\r\n'
const stream = (...chunks) => new ReadableStream({
  start(controller) {
    for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk)
    controller.close()
  },
})

test('AI reply assembles UTF-8 and lines split across chunks and stops at DONE', async () => {
  const bytes = encoder.encode(event('汉'))
  const split = bytes.indexOf(encoder.encode('汉')[0]) + 1
  const body = stream(bytes.slice(0, split), bytes.slice(split), event('字') + 'data: [DONE]\n' + event('ignored'))
  let reply = ''
  const rendered = []
  await readAiReply(body, delta => { reply += delta }, () => rendered.push(reply))
  assert.deepEqual(rendered, ['', '汉'])
  assert.equal(reply, '汉字')
})

test('AI reply retains content received before a malformed line in the same chunk', async () => {
  const deltas = []
  const rendered = []
  await assert.rejects(
    readAiReply(stream(event('kept') + 'data: malformed\n'),
      delta => deltas.push(delta), () => rendered.push(deltas.join(''))),
    SyntaxError,
  )
  assert.deepEqual(deltas, ['kept'])
  assert.deepEqual(rendered, [])
})

test('AI reply preserves partial content if the response stream fails', async () => {
  let source
  const body = new ReadableStream({ start(controller) { source = controller } })
  const failure = new Error('cancelled request')
  source.enqueue(encoder.encode(event('partial')))
  const deltas = []
  await assert.rejects(
    readAiReply(body, delta => deltas.push(delta), () => source.error(failure)),
    failure,
  )
  assert.deepEqual(deltas, ['partial'])
})

test('AI reply ignores an unterminated line at end of stream', async () => {
  const deltas = []
  await readAiReply(stream(event('complete') + event('unfinished').trimEnd()),
    delta => deltas.push(delta), () => {})
  assert.deepEqual(deltas, ['complete'])
})
