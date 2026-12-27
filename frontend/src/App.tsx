import { lazy, Suspense, type ReactElement } from 'react'
import { BrowserRouter, Navigate, Routes, Route, useLocation, useParams } from 'react-router-dom'
import Layout from './components/Layout'
import RequireAuth from './components/RequireAuth'
import RequireAdmin from './components/RequireAdmin'
import AIGate from './components/AIGate'
import RouteFallback from './components/RouteFallback'
import Login from './pages/Login'
import { ClusterProvider } from './contexts/ClusterProvider'
import ConfirmProvider from './components/ConfirmProvider'
import SnackbarProvider from './components/ui/Snackbar'
import { PageContextProvider } from './components/PageContextProvider'
import { usePermission } from './hooks/usePermission'
import ScreenBoundary from './components/ScreenBoundary'
import { quietImport } from './utils/quietImport'
import type { ModuleContract, ModuleRedirect, ModuleRoute } from './modules/contract'
import ModuleOn from './modules/ModuleOn'
import { MODULES, redirectAddress } from './modules/registry'

// Every page is its own chunk, fetched on first navigation: the modules' pages from their contracts (modules/registry),
// these here. Login stays in the entry chunk because it is the first screen.
// outside the console's frame: a file that cannot be read says so (OwnPlace), and does not reload the page over and over
const Setup = lazy(() => quietImport(() => import('./pages/Setup')))
const Account = lazy(() => import('./pages/Account'))
// An AI agent's sign-in lands here (chart mcp.oauth.enabled); the page says "not found" while that is off.
const OAuthConsent = lazy(() => quietImport(() => import('./pages/OAuthConsent')))
const NotFound = lazy(() => import('./pages/NotFound'))

// A route's own check of the person (ModuleRoute.allows): anyone it refuses goes where a refused page goes.
function RouteAllows({ allows, children }: { allows: NonNullable<ModuleRoute['allows']>; children: ReactElement }) {
  const { has, clusterNamespaces } = usePermission()
  return allows({ has, clusterNamespaces }) ? children : <Navigate to="/" replace />
}

// A module's address as the layout serves it: its page behind its own check, inside AIGate when it needs AI and inside
// RequireAdmin for an admin page.
function routeElement(route: ModuleRoute) {
  const Page = route.page
  let page = <Page />
  if (route.allows) page = <RouteAllows allows={route.allows}>{page}</RouteAllows>
  if (route.ai) page = <AIGate>{page}</AIGate>
  return route.admin ? <RequireAdmin page={`/${route.path}`}>{page}</RequireAdmin> : page
}

// An old address of a module's screen: the browser goes on to the screen's address now, in place of the old entry.
function OldAddress({ redirect }: { redirect: ModuleRedirect }) {
  const params = useParams()
  const { search, hash } = useLocation()
  return <Navigate to={redirectAddress(redirect, params, search, hash)} replace />
}

// What a module's address shows: console's as it is, another's behind ModuleOn, which draws it only while the chart has
// that module on (modules/registry, /cluster/features).
function whenOn(module: ModuleContract, element: ReactElement) {
  return module.alwaysOn ? element : <ModuleOn name={module.name} off={<NotFound />}>{element}</ModuleOn>
}

function App() {
  // The confirm window sits under the page context too, so the floating chat can read which confirmation is open,
  // and under the cluster, whose switch closes it.
  return (
    <BrowserRouter>
      <PageContextProvider>
      <ClusterProvider>
      <SnackbarProvider>
      <ConfirmProvider>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
          <Route path="/setup" element={<RequireAuth><RequireAdmin page="/setup"><ScreenBoundary place="screen" at="/setup"><Setup /></ScreenBoundary></RequireAdmin></RequireAuth>} />
          <Route path="/login" element={<Login />} />
          <Route path="/oauth/consent" element={<RequireAuth><ScreenBoundary place="screen" at="/oauth/consent"><OAuthConsent /></ScreenBoundary></RequireAuth>} />
          <Route path="/" element={<RequireAuth><Layout /></RequireAuth>}>
            {/* the screens and the old addresses of the modules (modules/registry), each drawn while its module is on */}
            {MODULES.flatMap((m) => m.routes.map((route) => (route.path
              ? <Route key={route.path} path={route.path} element={whenOn(m, routeElement(route))} />
              : <Route key="index" index element={whenOn(m, routeElement(route))} />)))}
            {MODULES.flatMap((m) => (m.redirects ?? []).map((redirect) =>
              <Route key={redirect.path} path={redirect.path} element={whenOn(m, <OldAddress redirect={redirect} />)} />))}
            <Route path="account" element={<Account />} />
            <Route path="*" element={<NotFound />} />
          </Route>
          </Routes>
        </Suspense>
      </ConfirmProvider>
      </SnackbarProvider>
      </ClusterProvider>
      </PageContextProvider>
    </BrowserRouter>
  )
}

export default App
