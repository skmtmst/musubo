// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import Step2Connect from './step2-connect'

afterEach(cleanup)

it('プロバイダーは自動判定したと見せず、利用者に確認を依頼する', () => {
  render(<Step2Connect sub={2} usesOtherTool={false} values={{channelId:'',channelSecret:'',providerId:'',loginChannelId:'',loginChannelSecret:''}} fieldErrors={{}} touchedFields={{}} acks={{}} onUpdate={vi.fn()} onValidateField={vi.fn()} onToggleAck={vi.fn()} onBackTo={vi.fn()} />)
  const instruction = '「プロバイダーID」をコピーして、下に貼り付ける'
  expect(screen.getByText(instruction)).toBeTruthy()
  expect(screen.getByRole('textbox', { name: 'プロバイダーID' })).toBeTruthy()
  expect(screen.queryByText('Messaging APIとLINEログインを同じプロバイダーにつなぎます。')).toBeNull()
  expect(screen.getByRole('link', { name: 'LINE Developersを開く' }).getAttribute('href')).toBe('https://developers.line.biz/console/')
})
