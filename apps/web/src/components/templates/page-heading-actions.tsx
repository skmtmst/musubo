'use client'

import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import Button, { CsvActionButton, type ButtonProps } from '@/components/shared/button'
import CopyTextButton from '@/components/shared/copy-text-button'
import { HeadingSecondaryVariantContext } from '@/components/shared/missing-input-host'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import { RowMenu, type RowMenuProps } from '@/components/shared/row-actions'
import { headingActionNodes, actionLabel } from './page-action-nodes'
import PageActionMenu from './page-action-menu'

function partitionHeadingNodes(nodes: ReactNode[]) {
  const buttons = nodes.filter((node): node is ReactElement<ButtonProps> => isValidElement<ButtonProps>(node) && (node.type === Button || node.type === CsvActionButton || node.type === CopyTextButton) && !node.props.hidden)
  const gatedPrimary = nodes.find((node): node is ReactElement<ButtonProps> => isValidElement<ButtonProps>(node) && node.type === PermissionGatedButton && node.props.variant === 'primary' && !node.props.hidden)
  const primary = buttons.find(node => node.props.variant === 'primary') ?? gatedPrimary
  const secondary = buttons.find(node => node !== primary && node.props.variant !== 'primary' && !/danger/.test(node.props.variant ?? '') && !/削除|消す/.test(actionLabel(node.props.children)))
  const menus = nodes.filter((node): node is ReactElement<RowMenuProps> => isValidElement(node) && node.type === RowMenu)
  const extras = buttons.filter(node => node !== primary && node !== secondary)
  const other = nodes.filter(node => node !== primary && !buttons.includes(node as ReactElement<ButtonProps>) && !menus.includes(node as ReactElement<RowMenuProps>))
  return { buttons, primary, secondary, menus, extras, other }
}

/** 題の右は副操作1つ（文字）・主操作1つ・その他のメニュー。操作と無効条件は元のボタンを保つ。 */
export default function PageHeadingActions({ children, presentation }: { children: ReactNode; presentation?: 'buttons' }) {
  if (presentation === 'buttons') return <span data-page-heading-actions data-heading-actions-presentation="buttons">{headingActionNodes(children).map((node, index) => <span key={index} data-heading-action>{node}</span>)}</span>
  const direct = partitionHeadingNodes(headingActionNodes(children))
  const styled = direct.buttons.length === 0 && !direct.primary
    ? partitionHeadingNodes(headingActionNodes(children, { unwrapStyled: true }))
    : null
  const { primary, secondary, menus, extras, other } = styled && (styled.buttons.length > 0 || Boolean(styled.primary)) && styled.extras.length === 0
    ? styled
    : direct
  return <HeadingSecondaryVariantContext.Provider value={true}><span data-page-heading-actions>
    {other}
    {secondary ? cloneElement(secondary, { variant: 'text', ...(secondary.type === CopyTextButton ? { size: 'standard' as const } : {}) }) : null}
    {primary}
    {extras.length ? <><PageActionMenu buttons={extras} menu={menus[0]} label="その他の操作" />{menus.slice(1)}</> : menus}
  </span></HeadingSecondaryVariantContext.Provider>
}
