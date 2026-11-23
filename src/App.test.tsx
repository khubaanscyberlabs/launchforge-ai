import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import App from './App'

// Simple test to verify setup
describe('App', () => {
  it('renders the main application title', () => {
    render(<App />)
    // Use getByRole for the h1 element
    const titleElement = screen.getByRole('heading', {
      name: /LaunchForge AI — Legacy Revival Studio/i
    })
    expect(titleElement).toBeDefined()
  })

  it('renders the security notice', () => {
    render(<App />)
    // Look for the span with the exact text
    const securityElements = screen.getAllByText(/No data leaves your browser/i)
    expect(securityElements.length).toBeGreaterThan(0)
  })

  it('shows project status information', () => {
    render(<App />)
    const statusElement = screen.getByText(/Task 1.1 Complete/i)
    const implementationStatusElement = screen.getByText(/Implementation Status/i)
    expect(statusElement).toBeDefined()
    expect(implementationStatusElement).toBeDefined()
  })

  it('displays available commands', () => {
    render(<App />)
    const devCommand = screen.getByText(/npm run dev/i)
    const buildCommand = screen.getByText(/npm run build/i)
    expect(devCommand).toBeDefined()
    expect(buildCommand).toBeDefined()
  })
})
