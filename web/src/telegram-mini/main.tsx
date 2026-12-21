import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { telegramWebApp } from './api.ts'
import './mini.css'

const telegram = telegramWebApp()
const useTelegramTheme = () => {
  if (telegram?.colorScheme) document.documentElement.dataset.theme = telegram.colorScheme
}
useTelegramTheme()
telegram?.onEvent?.('themeChanged', useTelegramTheme)
telegram?.ready()

createRoot(document.getElementById('root')!).render(<App initData={telegram?.initData ?? ''} />)
