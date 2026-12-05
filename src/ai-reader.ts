import { renderMarkdown } from './ai-markdown.js'
import { readAiReply } from './ai-reply-stream.js'
import type { Excerpt, Note, Position } from './sync.js'

type AiReaderContext = {
  onComputer: boolean
  settingsPanel: HTMLDetailsElement
  selectionActions: HTMLElement
  currentSelection: () => { excerpt: Excerpt; bookName: string } | undefined
  noteGroup: (position: Position) => string
  createNote: (fields: Omit<Note, 'id' | 'updated'>) => boolean
  showError: (error: unknown) => void
}

export function createAiReader({
  onComputer, settingsPanel, selectionActions, currentSelection, noteGroup, createNote, showError,
}: AiReaderContext) {
  const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
  const aiSettings = element<HTMLDetailsElement>('ai-settings')
  const aiSettingsForm = element<HTMLFormElement>('ai-settings-form')
  const aiSettingsStatus = element('ai-settings-status')
  const aiProvider = element<HTMLSelectElement>('ai-provider')
  const aiApiFields = element('ai-api-fields')
  const aiCodexHelp = element('ai-codex-help')
  const aiCodexModel = element<HTMLSelectElement>('ai-codex-model')
  const aiCodexEffort = element<HTMLSelectElement>('ai-codex-effort')
  const aiCodexModelStatus = element('ai-codex-model-status')
  let codexModels: { id: string, name: string, efforts: string[] }[] | undefined
  let codexModelsLoading = false
  const aiUrl = element<HTMLInputElement>('ai-url')
  const aiKey = element<HTMLInputElement>('ai-key')
  const aiModel = element<HTMLInputElement>('ai-model')
  const aiPromptAsk = element<HTMLTextAreaElement>('ai-prompt-ask')
  const aiPromptTranslate = element<HTMLTextAreaElement>('ai-prompt-translate')
  const aiTemplateAsk = element<HTMLTextAreaElement>('ai-template-ask')
  const aiTemplateTranslate = element<HTMLTextAreaElement>('ai-template-translate')
  let aiConfigured = false

  async function aiRequest(path: string, init?: RequestInit) {
    const response = await fetch('/api/ai/' + path, init)
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || 'AI 请求失败。')
    return response
  }

  function updateAiProvider() {
    const useCodex = aiProvider.value === 'codex'
    aiApiFields.hidden = useCodex
    aiCodexHelp.hidden = !useCodex
    aiUrl.disabled = useCodex
    if (useCodex && aiSettings.open) {
      void loadCodexModels()
      void refreshCodexLoginButton()
    }
  }

  aiProvider.onchange = updateAiProvider
  aiSettings.addEventListener('toggle', updateAiProvider)

  function showCodexEfforts(effort = '') {
    const model = codexModels?.find(model => model.id === aiCodexModel.value)
    const efforts = model?.efforts ?? (aiCodexModel.value && effort ? [effort] : [])
    aiCodexEffort.replaceChildren(new Option('模型默认', ''), ...efforts.map(value => new Option(value, value)))
    aiCodexEffort.value = efforts.includes(effort) ? effort : ''
    aiCodexEffort.disabled = !efforts.length
  }

  function showCodexModel(model: string, effort: string) {
    const options = (codexModels ?? []).map(item => new Option(item.name, item.id))
    if (model && !options.some(option => option.value === model)) options.push(new Option(model + '（已保存）', model))
    aiCodexModel.replaceChildren(new Option('自动选择', ''), ...options)
    aiCodexModel.value = model
    showCodexEfforts(effort)
  }

  let codexSelectionSave = Promise.resolve()

  function saveCodexSelection() {
    const body = JSON.stringify({ codexModel: aiCodexModel.value, codexEffort: aiCodexEffort.value })
    aiSettingsStatus.textContent = '正在保存 Codex 选择…'
    const pending = codexSelectionSave.then(async () => {
      try {
        await aiRequest('settings', {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body, keepalive: true,
        })
        if (codexSelectionSave === pending) aiSettingsStatus.textContent = '已保存。'
      } catch (error) {
        if (codexSelectionSave === pending) aiSettingsStatus.textContent = error instanceof Error ? error.message : String(error)
      }
    })
    codexSelectionSave = pending
  }

  aiCodexModel.onchange = () => {
    showCodexEfforts()
    saveCodexSelection()
  }
  aiCodexEffort.onchange = saveCodexSelection

  async function loadCodexModels() {
    if (codexModels || codexModelsLoading) return
    codexModelsLoading = true
    aiCodexModelStatus.hidden = false
    aiCodexModelStatus.textContent = '正在加载 Codex 模型…'
    try {
      const response = await fetch('/api/ai/codex-models', { cache: 'no-store' })
      if (response.status === 404) throw new Error('请重启 Reader 服务并刷新页面，以加载 Codex 模型列表。')
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || '无法读取 Codex 模型列表。')
      codexModels = result
      showCodexModel(aiCodexModel.value, aiCodexEffort.value)
      aiCodexModelStatus.hidden = true
    } catch (error) {
      aiCodexModelStatus.textContent = error instanceof Error ? error.message : String(error)
    } finally {
      codexModelsLoading = false
    }
  }

  const codexLoginButton = element<HTMLButtonElement>('ai-codex-login')
  const codexVerifyLink = element<HTMLAnchorElement>('ai-codex-verify')
  const codexLoginStatus = element('ai-codex-login-status')

  async function refreshCodexLoginButton() {
    if (codexLoginButton.disabled) return
    codexLoginButton.disabled = true
    try {
      const { signedIn } = await (await aiRequest('codex-status', { cache: 'no-store' })).json()
      codexLoginButton.textContent = signedIn ? '切换账号' : '登录 ChatGPT'
    } catch {
      // The sign-in action remains available if the status check fails.
    } finally {
      codexLoginButton.disabled = false
    }
  }

  codexLoginButton.onclick = async () => {
    codexLoginButton.disabled = true
    codexVerifyLink.hidden = true
    codexLoginStatus.textContent = '正在请求设备授权…'
    try {
      let state = await (await aiRequest('codex-login', { method: 'POST' })).json()
      while (state.status === 'pending') {
        if (state.code && state.url) {
          codexVerifyLink.href = state.url
          codexVerifyLink.hidden = false
          codexLoginStatus.textContent = '请打开授权页面并输入一次性代码 ' + state.code
        }
        await new Promise(resolve => setTimeout(resolve, 2000))
        state = await (await aiRequest('codex-login', { cache: 'no-store' })).json()
      }
      if (state.status !== 'complete') throw new Error(state.error || '设备授权已结束，请重试。')
      codexLoginButton.textContent = '切换账号'
      codexLoginStatus.textContent = ''
    } catch (error) {
      codexLoginStatus.textContent = error instanceof Error ? error.message : String(error)
    } finally {
      codexVerifyLink.hidden = true
      codexLoginButton.disabled = false
    }
  }

  function showAiSettings(settings: { provider?: string, url: string, model: string, codexModel?: string, codexEffort?: string, prompts: { ask: string, translate: string }, templates: { ask: string, translate: string }, configured: boolean, hasKey: boolean }) {
    aiProvider.value = settings.provider ?? 'api'
    updateAiProvider()
    aiUrl.value = settings.url
    aiModel.value = settings.model
    showCodexModel(settings.codexModel ?? '', settings.codexEffort ?? '')
    aiPromptAsk.value = settings.prompts.ask
    aiPromptTranslate.value = settings.prompts.translate
    aiTemplateAsk.value = settings.templates.ask
    aiTemplateTranslate.value = settings.templates.translate
    aiKey.value = ''
    aiKey.placeholder = settings.hasKey ? '已保存' : ''
    aiConfigured = settings.configured
  }

  function openAiSettings(message: string) {
    settingsPanel.open = aiSettings.open = true
    aiSettingsStatus.textContent = message
    const input = aiProvider.value === 'codex' ? aiCodexModel : aiUrl.value ? aiModel : aiUrl
    input.focus()
  }

  element('ai-openrouter').onclick = () => {
    aiUrl.value = 'https://openrouter.ai/api/v1'
    aiModel.value = 'openrouter/free'
    aiSettingsStatus.textContent = '填上 OpenRouter 的密钥，再保存。'
    aiKey.focus()
  }

  aiSettingsForm.onsubmit = async event => {
    event.preventDefault()
    const save = aiSettingsForm.querySelector<HTMLButtonElement>('button[type="submit"]')!
    save.disabled = true
    aiCodexModel.disabled = true
    aiCodexEffort.disabled = true
    aiSettingsStatus.textContent = '正在保存…'
    try {
      await codexSelectionSave
      const response = await aiRequest('settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: aiProvider.value,
          url: aiUrl.value.trim(), key: aiKey.value.trim(), model: aiModel.value.trim(),
          codexModel: aiCodexModel.value, codexEffort: aiCodexEffort.value,
          prompts: { ask: aiPromptAsk.value, translate: aiPromptTranslate.value },
          templates: { ask: aiTemplateAsk.value, translate: aiTemplateTranslate.value },
        }),
      })
      showAiSettings(await response.json())
      aiSettingsStatus.textContent = '已保存。'
    } catch (error) {
      aiSettingsStatus.textContent = error instanceof Error ? error.message : String(error)
    } finally {
      save.disabled = false
      aiCodexModel.disabled = false
      showCodexEfforts(aiCodexEffort.value)
    }
  }

  type AiAction = 'ask' | 'translate'
  type AiChat = {
    action: AiAction, excerpt: Excerpt, book: string, chapter: string,
    messages: { role: 'user' | 'assistant', content: string }[],
  }
  const aiChatPanel = element<HTMLDetailsElement>('ai-chat')
  const aiChatMessages = element('ai-chat-messages')
  const aiChatForm = element<HTMLFormElement>('ai-chat-form')
  const aiChatInput = element<HTMLTextAreaElement>('ai-chat-input')
  const aiChatSend = element<HTMLButtonElement>('ai-chat-send')
  const aiChatSave = element<HTMLButtonElement>('ai-chat-save')
  const aiChatStatus = element('ai-chat-status')
  let aiChat: AiChat | undefined
  let aiController: AbortController | undefined

  function endAiChat() {
    aiController?.abort()
    aiChat = undefined
    aiChatMessages.replaceChildren()
    aiChatInput.value = aiChatStatus.textContent = ''
    aiChatSave.disabled = true
    aiChatPanel.open = false
    aiChatPanel.hidden = true
  }

  function startAiChat(action: AiAction) {
    const selection = currentSelection()
    if (!selection) return
    const { excerpt, bookName } = selection
    selectionActions.hidePopover()
    if (!aiConfigured) return openAiSettings('先填好 AI 地址和模型名。')
    if (aiChat && !confirm('结束当前对话？')) return
    endAiChat()
    aiChat = { action, excerpt, book: bookName.replace(/\.[^.]+$/, ''), chapter: noteGroup(excerpt.start), messages: [] }
    element('ai-chat-head').textContent = action === 'ask' ? '询问' : '翻译'
    element('ai-chat-excerpt').textContent = excerpt.text
    aiChatPanel.hidden = false
    aiChatPanel.open = true
    if (action === 'translate') void sendAi('')
    else aiChatInput.focus()
  }

  async function sendAi(content: string) {
    const chat = aiChat
    if (!chat || aiController) return
    const controller = aiController = new AbortController()
    chat.messages.push({ role: 'user', content })
    const asked = document.createElement('p')
    asked.className = 'ai-question'
    asked.textContent = content
    if (content) aiChatMessages.append(asked)
    const reply = document.createElement('div')
    reply.className = 'ai-reply'
    aiChatMessages.append(reply)
    aiChatInput.value = aiChatStatus.textContent = ''
    aiChatSend.textContent = '停止'
    let text = ''
    try {
      const response = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: chat.action, book: chat.book, chapter: chat.chapter, excerpt: chat.excerpt.text, messages: chat.messages }),
        signal: controller.signal,
      })
      if (!response.ok || !response.body) throw new Error((await response.json().catch(() => null))?.error || 'AI 请求失败。')
      await readAiReply(response.body, content => { text += content },
        () => reply.replaceChildren(renderMarkdown(text)))
      reply.replaceChildren(renderMarkdown(text))
    } catch (error) {
      if (!controller.signal.aborted) aiChatStatus.textContent = text ? '回答没有收完。' : error instanceof Error ? error.message : String(error)
    } finally {
      if (aiController === controller) {
        aiController = undefined
        aiChatSend.textContent = '发送'
      }
    }
    if (aiChat !== chat) return
    if (text) chat.messages.push({ role: 'assistant', content: text })
    else {
      // Drop the unanswered question so sending again does not repeat it.
      chat.messages.pop()
      asked.remove()
      reply.remove()
      aiChatInput.value = content
      if (!controller.signal.aborted) aiChatStatus.textContent ||= '没有收到回答。'
    }
  }

  aiChatForm.onsubmit = event => {
    event.preventDefault()
    if (aiController) return aiController.abort()
    const content = aiChatInput.value.trim()
    if (content) void sendAi(content)
    // A failed translation has no question to type, so 发送 on an empty box retries it.
    else if (aiChat?.action === 'translate' && !aiChat.messages.length) void sendAi('')
  }

  aiChatInput.onkeydown = event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
    event.preventDefault()
    aiChatForm.requestSubmit()
  }

  document.addEventListener('selectionchange', () => {
    const selection = getSelection()
    const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : undefined
    const container = range?.commonAncestorContainer
    const reply = (container instanceof Element ? container : container?.parentElement)?.closest('.ai-reply')
    aiChatSave.disabled = !reply || !aiChatMessages.contains(reply) || !selection!.toString().trim()
  })

  aiChatSave.onclick = () => {
    const text = getSelection()?.toString().trim()
    if (!aiChat || !text) return
    if (createNote({ text, at: aiChat.excerpt.start, excerpt: aiChat.excerpt })) aiChatStatus.textContent = '已存为笔记。'
  }

  element('ai-chat-end').onclick = endAiChat
  const askAction = element('selection-ask')
  const translateAction = element('selection-translate')
  askAction.onclick = () => startAiChat('ask')
  translateAction.onclick = () => startAiChat('translate')

  if (onComputer) {
    aiSettings.hidden = false
    void aiRequest('settings', { cache: 'no-store' }).then(response => response.json()).then(showAiSettings).catch(showError)
  }

  return {
    endChat: endAiChat,
    showSelectionActions(onSelection: boolean) {
      askAction.hidden = translateAction.hidden = !onComputer || !onSelection
    },
  }
}
