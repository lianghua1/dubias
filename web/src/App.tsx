import { lazy } from 'react'
import { HashRouter, Link, Route, Routes } from 'react-router'
import { MotionConfig } from 'framer-motion'
import { ThemeProvider } from 'next-themes'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AppShell } from '@/components/app-shell'
import { I18nProvider, useI18n } from '@/i18n'
import DetectRoute from '@/routes/detect'

// 参考库页面不在首屏，按需加载。
const LibraryRoute = lazy(() => import('@/routes/library'))
const LibraryModelRoute = lazy(() => import('@/routes/library-model'))
const ReportsRoute = lazy(() => import('@/routes/reports'))

function NotFound() {
  const { t } = useI18n()
  return (
    <div className="fp-page">
      <h1 className="text-h1">{t('app.notFound')}</h1>
      <Link to="/" className="w-fit text-body text-primary">{t('app.backHome')}</Link>
    </div>
  )
}

export default function App() {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange storageKey="fp-theme">
      <I18nProvider>
        <MotionConfig reducedMotion="user">
          <TooltipProvider>
            <HashRouter useTransitions={false}>
              <Routes>
                <Route element={<AppShell detect={<DetectRoute />} />}>
                  <Route index element={null} />
                  <Route path="/library" element={<LibraryRoute />} />
                  <Route path="/library/:modelId" element={<LibraryModelRoute />} />
                  <Route path="/reports" element={<ReportsRoute />} />
                  <Route path="*" element={<NotFound />} />
                </Route>
              </Routes>
            </HashRouter>
          </TooltipProvider>
        </MotionConfig>
      </I18nProvider>
    </ThemeProvider>
  )
}
