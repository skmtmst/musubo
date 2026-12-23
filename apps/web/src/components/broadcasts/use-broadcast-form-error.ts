import { useCallback, useState, type SetStateAction } from 'react'

export function useBroadcastFormError() {
  const [state, setState] = useState({ message: '', validation: false, problem: '' })
  const setError = useCallback((value: SetStateAction<string>) => {
    setState(previous => ({
      message: typeof value === 'function' ? value(previous.message) : value,
      validation: false,
      problem: '',
    }))
  }, [])
  const setValidationError = useCallback((message: string, problem = message) => {
    setState({ message, validation: true, problem })
  }, [])
  const resolveValidationError = useCallback((problem: string) => {
    setState(previous => previous.validation && previous.problem !== problem
      ? { message: '', validation: false, problem: '' }
      : previous)
  }, [])
  return {
    error: state.message,
    isValidationError: state.validation,
    validationProblem: state.problem,
    setError,
    setValidationError,
    resolveValidationError,
  }
}
