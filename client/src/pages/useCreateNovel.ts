import { useRef, useState, type KeyboardEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import type { NovelConstraint } from '../types'
import { novelApi } from '../api'
import { extractProtagonistName } from '../utils/protagonist'

function hardConstraints(lines: string): NovelConstraint[] {
  const createdAt = new Date().toISOString()
  return lines.split('\n').map((row) => row.trim()).filter(Boolean).map((text) => {
    const name = extractProtagonistName(text)
    return {
      id: crypto.randomUUID(), text, level: 'must', enabled: true, createdAt,
      ...(name ? { keyword: name, replaceWith: name } : {})
    }
  })
}

export function useCreateNovel() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [inspiration, setInspiration] = useState('')
  const [bookTitle, setBookTitle] = useState('')
  const [hardReqs, setHardReqs] = useState('')
  const [error, setError] = useState<string | null>(null)
  const submitting = useRef(false)
  const mutation = useMutation({
    mutationFn: ({ idea, title, requirements }: { idea: string; title?: string; requirements: string }) => {
      const constraints = hardConstraints(requirements)
      return constraints.length ? novelApi.create(idea, title, constraints) : novelApi.create(idea, title)
    },
    retry: false,
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ['novels'] }) },
    onSettled: () => { submitting.current = false }
  })

  const submitCreate = (): void => {
    const idea = inspiration.trim()
    const title = bookTitle.trim() || undefined
    if (!idea || submitting.current || mutation.isPending) return
    if (title && title.length > 120) return setError('书名最多 120 个字，请缩短后再创建。')
    if (idea.length > 2000) return setError('灵感最多 2000 个字，请缩短后再创建。')
    submitting.current = true
    setError(null)
    mutation.mutate({ idea, title, requirements: hardReqs }, {
      onSuccess: (created) => navigate('/novels/' + created.id),
      onError: (cause) => setError(cause instanceof Error ? cause.message : String(cause))
    })
  }

  const submitOnEnter = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter' || event.repeat || event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    submitCreate()
  }

  return {
    inspiration, setInspiration, bookTitle, setBookTitle, hardReqs, setHardReqs,
    error, creating: mutation.isPending, submitCreate, submitOnEnter
  }
}
