import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { StoreProvider } from './store'
import Upload from './screens/Upload'
import Analyzing from './screens/Analyzing'
import Draft from './screens/Draft'
import Editor from './screens/Editor'
import Export from './screens/Export'

export default function App() {
  return (
    <StoreProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Upload />} />
          <Route path="/analyzing" element={<Analyzing />} />
          <Route path="/draft" element={<Draft />} />
          <Route path="/editor" element={<Editor />} />
          <Route path="/export" element={<Export />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </StoreProvider>
  )
}
