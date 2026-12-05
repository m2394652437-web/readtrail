export async function readAiReply(
  body: NonNullable<Response['body']>,
  onDelta: (content: string) => void,
  onChunk: () => void,
): Promise<void> {
  let buffer = ''
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    const lines = (buffer + chunk).split('\n')
    buffer = lines.pop()!
    for (const line of lines) {
      const data = line.match(/^data: ?(.*)/)?.[1].trim()
      if (!data) continue
      if (data === '[DONE]') return
      onDelta(JSON.parse(data).choices?.[0]?.delta?.content ?? '')
    }
    onChunk()
  }
}
