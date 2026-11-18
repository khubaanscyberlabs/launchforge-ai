import '@testing-library/jest-dom'
import { expect, afterEach } from 'vitest'
import { cleanup, configure } from '@testing-library/react'

// App-level tests render the whole workflow. Allow for CPU contention when files run in parallel.
configure({ asyncUtilTimeout: 5000 })

// Cleanup after each test
afterEach(() => {
  cleanup()
})

// Extend expect with custom matchers
expect.extend({
  toBeWithinRange(received: number, floor: number, ceiling: number) {
    const pass = received >= floor && received <= ceiling
    if (pass) {
      return {
        message: () => `expected ${received} not to be within range ${floor} - ${ceiling}`,
        pass: true
      }
    } else {
      return {
        message: () => `expected ${received} to be within range ${floor} - ${ceiling}`,
        pass: false
      }
    }
  }
})
