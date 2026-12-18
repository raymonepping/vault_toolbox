// One polite toast, shown by the default layout's live region.
export function useToast() {
  const message = useState<string>('toast', () => '')
  let timer: ReturnType<typeof setTimeout> | undefined
  function show(text: string) {
    message.value = text
    clearTimeout(timer)
    timer = setTimeout(() => { message.value = '' }, 8000)
  }
  return { message, show }
}
