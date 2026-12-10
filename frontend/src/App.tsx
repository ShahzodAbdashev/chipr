import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { StoreProvider } from './store'
import Upload from './screens/Upload'
import Analyzing from './screens/Analyzing'
import Draft from './screens/Draft'
import Editor from './screens/Editor'
import Export from './screens/Export'
import Shell from './Shell'

export default function App() {
  return (
    <BrowserRouter>
      <StoreProvider>
        <Routes>
          <Route path="/" element={<Upload />} />
          <Route path="/analyzing" element={<Analyzing />} />
          <Route path="/draft" element={<Shell><Draft /></Shell>} />
          <Route path="/editor" element={<Shell><Editor /></Shell>} />
          <Route path="/export" element={<Shell><Export /></Shell>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </StoreProvider>
    </BrowserRouter>
  )
}
