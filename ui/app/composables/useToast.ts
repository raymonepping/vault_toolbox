// One polite toast, shown by the default layout's live region.
export function useToast() {
  const message = useState<string>('toast', () => '')
  // 'error' turns the text red; the toast stays polite either way.
  const tone = useState<'ok' | 'error'>('toast-tone', () => 'ok')
  let timer: ReturnType<typeof setTimeout> | undefined
  function show(text: string, t: 'ok' | 'error' = 'ok') {
    message.value = text
    tone.value = t
    clearTimeout(timer)
    timer = setTimeout(() => { message.value = '' }, 8000)
  }
  return { message, tone, show }
}
