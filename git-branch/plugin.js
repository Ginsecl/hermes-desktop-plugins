/**
 * git-branch — a status-bar branch switcher.
 *
 * The desktop app's own branch UI can only switch to the DEFAULT branch (the
 * composer kebab's "switch to <default>" item) or open a new worktree. This
 * plugin adds the missing third thing: an in-place `git switch` to ANY branch,
 * from a chip at the right end of the status bar.
 *
 * Chip:  ⎇ <branch> [·N dirty]      (hidden when the workspace is not a repo)
 * Click: Popover with a filter field + every local/remote-tracking branch.
 *        Sicking one runs the app's own `hermes:git:branchSwitch` IPC, so the
 *        switch behaves exactly like the core branch actions.
 *
 * Written against the runtime plugin contract: no JSX (the file loads
 * uncompiled), imports limited to @hermes/plugin-sdk / react*.
 */

import {
  atom,
  cn,
  Codicon,
  haptic,
  host,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ScrollArea,
  SearchField,
  usePluginI18n,
  useValue
} from '@hermes/plugin-sdk'
import { useEffect, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'git-branch'

const MESSAGES = {
  en: {
    chipTip: (branch) => `Branch: ${branch} — click to switch`,
    chipTipDirty: (branch, n) => `Branch: ${branch} · ${n} uncommitted change(s) — a switch may be refused`,
    loading: 'Reading branches…',
    notRepo: 'Not a git repository',
    searchPlaceholder: 'Filter branches',
    noMatch: 'No matching branch',
    trunk: 'default',
    switched: (branch) => `Switched to ${branch}`,
    switchFailed: (branch, err) => `Could not switch to ${branch}: ${err}`,
    dirtyHint: 'The working tree has uncommitted changes. Commit or stash them first, or git will refuse the switch.'
  },
  zh: {
    chipTip: (branch) => `分支：${branch} — 点击切换`,
    chipTipDirty: (branch, n) => `分支：${branch} · ${n} 处未提交改动 — 切换可能被 git 拒绝`,
    loading: '读取分支…',
    notRepo: '不是 Git 仓库',
    searchPlaceholder: '筛选分支',
    noMatch: '没有匹配的分支',
    trunk: '默认',
    switched: (branch) => `已切换到 ${branch}`,
    switchFailed: (branch, err) => `无法切换到 ${branch}：${err}`,
    dirtyHint: '工作区有未提交改动。先提交或 stash，否则 git 会拒绝切换。'
  }
}

/** `repo: null` = not probed yet; `repo: false` = the cwd is not a repo. */
const EMPTY = { cwd: '', branch: '', branches: [], dirty: 0, repo: null, loading: false }

const $state = atom({ ...EMPTY })
const $pending = atom('')

/** Non-reactive translator for handlers; components use `usePluginI18n`. */
let translator = key => key

const gitBridge = () => (typeof window === 'undefined' ? null : window.hermesDesktop?.git || null)

const readableError = error => {
  if (!error) {
    return 'unknown error'
  }

  const text = String(error.message || error)
  // The IPC rejects with `Error invoking remote method …: Error: <git stderr>`;
  // keep the git sentence, drop the transport noise.
  const tail = text.includes(': Error: ') ? text.slice(text.lastIndexOf(': Error: ') + 9) : text

  return tail.trim().slice(0, 400) || 'unknown error'
}

/** Read the live branch + dirty count (cheap probe). `full` also lists branches. */
async function refresh(full = false) {
  const git = gitBridge()
  const cwd = String(host.state.cwd.get() || '').trim()
  const previous = $state.get()

  if (!git?.repoStatus || !cwd) {
    $state.set({ ...EMPTY, cwd })

    return
  }

  $state.set({ ...previous, cwd, loading: full })

  let status = null

  try {
    status = await git.repoStatus(cwd)
  } catch {
    status = null
  }

  if (!status) {
    $state.set({ ...EMPTY, cwd, repo: false })

    return
  }

  // Keep a previous list only while it still belongs to this cwd — a repo switch
  // must never show another repo's branches.
  let branches = full ? [] : previous.cwd === cwd ? previous.branches : []

  if (full && git.branchList) {
    try {
      branches = (await git.branchList(cwd)) || []
    } catch {
      branches = []
    }
  }

  $state.set({
    cwd,
    branch: status.branch || '',
    branches,
    dirty: Number(status.changed || 0),
    repo: true,
    loading: false
  })
}

async function switchTo(branch) {
  const git = gitBridge()
  const cwd = String(host.state.cwd.get() || '').trim()

  if (!git?.branchSwitch || !cwd || !branch || $pending.get()) {
    return
  }

  $pending.set(branch)

  try {
    await git.branchSwitch(cwd, branch)
    haptic('success')
    host.notify({ kind: 'info', message: translator('switched', branch) })
    await refresh(true)
    // The core coding rail re-probes on window focus (store/coding-status.ts),
    // so a synthetic focus event makes the composer's ⎇ label and +/- move
    // immediately instead of waiting for the next real focus.
    window.dispatchEvent(new Event('focus'))
  } catch (error) {
    host.notify({ kind: 'error', message: translator('switchFailed', branch, readableError(error)) })
  } finally {
    $pending.set('')
  }
}

function BranchRow({ branch, pending, t }) {
  const [hover, setHover] = useState(false)
  const isPending = pending === branch.name
  const muted = branch.isRemote && !branch.checkedOut

  return jsxs('button', {
    type: 'button',
    disabled: Boolean(pending),
    onMouseEnter: () => setHover(true),
    onMouseLeave: () => setHover(false),
    onClick: () => void switchTo(branch.name),
    className: cn(
      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs',
      'text-(--ui-text-secondary) hover:bg-(--ui-bg-elevated)',
      branch.checkedOut && 'font-medium text-(--ui-text-primary)',
      isPending && 'opacity-60'
    ),
    children: [
      jsx('span', {
        className: 'flex w-3.5 shrink-0 justify-center',
        children: branch.checkedOut
          ? jsx(Codicon, { name: 'check', size: 11 })
          : isPending
            ? jsx(Codicon, { name: 'loading', size: 11, spinning: true })
            : hover
              ? jsx(Codicon, { name: 'arrow-right', size: 11 })
              : null
      }),
      jsx('span', {
        className: cn('min-w-0 flex-1 truncate font-mono text-[0.6875rem]', muted && 'opacity-75'),
        children: branch.name
      }),
      branch.isDefault
        ? jsx('span', {
            className: 'shrink-0 rounded px-1 text-[0.625rem] text-(--ui-text-tertiary)',
            children: t('trunk')
          })
        : null,
      branch.isRemote ? jsx(Codicon, { name: 'cloud', size: 11, className: 'shrink-0 text-(--ui-text-quaternary)' }) : null,
      branch.worktreePath && !branch.checkedOut
        ? jsx(Codicon, { name: 'folder', size: 11, className: 'shrink-0 text-(--ui-text-quaternary)' })
        : null
    ]
  })
}

function BranchPanel({ t }) {
  const state = useValue($state)
  const pending = useValue($pending)
  const [query, setQuery] = useState('')

  useEffect(() => {
    void refresh(true)
  }, [])

  const rows = state.branches.filter(branch => branch.name.toLowerCase().includes(query.trim().toLowerCase()))

  return jsxs('div', {
    className: 'flex max-h-[min(60vh,26rem)] flex-col gap-1.5',
    children: [
      jsx(SearchField, {
        placeholder: t('searchPlaceholder'),
        value: query,
        onChange: setQuery,
        containerClassName: 'px-0.5',
        'aria-label': t('searchPlaceholder')
      }),
      state.branch
        ? jsxs('div', {
            className: 'flex items-center gap-1.5 px-2 text-(--ui-text-quaternary)',
            children: [
              jsx(Codicon, { name: 'git-branch', size: 11 }),
              jsx('span', {
                className: 'min-w-0 flex-1 truncate font-mono text-[0.6875rem] text-(--ui-text-secondary)',
                children: state.branch
              }),
              state.dirty > 0
                ? jsx('span', { className: 'shrink-0 rounded px-1 text-[0.625rem]', children: `${state.dirty}` })
                : null
            ]
          })
        : null,
      state.dirty > 0
        ? jsx('div', {
            className: 'px-2 text-[0.6875rem] leading-snug text-(--ui-text-tertiary)',
            children: t('dirtyHint')
          })
        : null,
      jsx(ScrollArea, {
        className: 'min-h-0 flex-1',
        children: jsx('div', {
          className: 'flex flex-col gap-0.5 py-0.5',
          children:
            state.loading && !state.branches.length
              ? jsx('div', { className: 'px-2 py-3 text-xs text-(--ui-text-tertiary)', children: t('loading') })
              : rows.length
                ? rows.map(branch => jsx(BranchRow, { branch, pending, t }, branch.name))
                : jsx('div', {
                    className: 'px-2 py-3 text-xs text-(--ui-text-tertiary)',
                    children: state.repo === false ? t('notRepo') : t('noMatch')
                  })
        })
      })
    ]
  })
}

function BranchChip({ t }) {
  const state = useValue($state)
  const [open, setOpen] = useState(false)

  // The chip follows the focused workspace: a session switch or a `cd` changes
  // `cwd`, so the label can never keep describing the previous repo.
  useEffect(() => {
    void refresh(false)

    return host.state.cwd.listen((next, prev) => {
      if (String(next || '') !== String(prev || '')) {
        void refresh(false)
      }
    })
  }, [])

  // Coming back to the window: an outside terminal may have switched branches.
  useEffect(() => {
    const onFocus = () => void refresh(false)
    window.addEventListener('focus', onFocus)

    return () => window.removeEventListener('focus', onFocus)
  }, [])

  if (state.repo === false || !state.branch) {
    return null
  }

  return jsxs(Popover, {
    open,
    onOpenChange: setOpen,
    children: [
      jsx(PopoverTrigger, {
        asChild: true,
        children: jsxs('button', {
          type: 'button',
          title: state.dirty > 0 ? t('chipTipDirty', state.branch, state.dirty) : t('chipTip', state.branch),
          className:
            'flex h-full items-center gap-1 px-1.5 text-[0.6875rem] text-(--ui-text-tertiary) hover:text-(--ui-text-primary)',
          children: [
            jsx(Codicon, { name: 'git-branch', size: 11 }),
            jsx('span', { className: 'max-w-40 truncate font-mono', children: state.branch }),
            state.dirty > 0
              ? jsx('span', { className: 'shrink-0 rounded px-1 text-[0.625rem]', children: `·${state.dirty}` })
              : null
          ]
        })
      }),
      jsx(PopoverContent, {
        side: 'top',
        align: 'end',
        sideOffset: 8,
        className: 'w-80 p-1.5',
        children: jsx(BranchPanel, { t })
      })
    ]
  })
}

export default {
  id: ID,
  name: 'Git Branch Switcher',
  description: 'A ⎇ chip in the status bar: click it to switch the workspace to any branch.',
  register(ctx) {
    ctx.i18n.register(MESSAGES)
    translator = ctx.i18n.t

    ctx.register({
      id: 'chip',
      area: 'statusBar.right',
      order: 95,
      render: function GitBranchChip() {
        const t = usePluginI18n(ID)

        return jsx(BranchChip, { t })
      }
    })
  }
}