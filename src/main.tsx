import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import LaunchForgeIntro from './components/LaunchForgeIntro'
import './index.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LaunchForgeIntro />
    <App />
  </React.StrictMode>
)
