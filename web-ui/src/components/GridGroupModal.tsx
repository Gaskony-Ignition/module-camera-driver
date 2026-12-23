import { useState, useRef, useEffect, useCallback } from 'react'
import Modal from './Modal'

interface GroupSummary {
  id: string
  name: string
}

interface GridGroupModalProps {
  isOpen: boolean
  onClose: () => void
  onCreate: (name: string) => void
  /** The custom groups (not "All Cameras", which cannot be renamed or deleted). */
  groups?: GroupSummary[]
  onRename?: (id: string, name: string) => void
  onDelete?: (id: string) => void
}

/** One existing group: its name, editable in place, and a delete that asks first. */
function GroupRow({ group, onRename, onDelete }: {
  group: GroupSummary
  onRename: (id: string, name: string) => void
  onDelete: (id: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(group.name)
  const [confirming, setConfirming] = useState(false)

  const save = () => {
    const trimmed = name.trim()
    if (!trimmed) return
    onRename(group.id, trimmed)
    setEditing(false)
  }

  if (editing) {
    return (
      <li className="grid-group-row">
        <input
          className="form-input"
          aria-label={`New name for ${group.name}`}
          value={name}
          autoFocus
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); save() }
            if (e.key === 'Escape') { e.preventDefault(); setEditing(false); setName(group.name) }
          }}
        />
        <button className="btn btn-sm btn-primary" onClick={save}>Save</button>
        <button className="btn btn-sm btn-ghost" onClick={() => { setEditing(false); setName(group.name) }}>Cancel</button>
      </li>
    )
  }
  if (confirming) {
    return (
      <li className="grid-group-row">
        <span className="grid-group-name">Delete &quot;{group.name}&quot;?</span>
        <button className="btn btn-sm btn-danger" onClick={() => onDelete(group.id)}>Delete</button>
        <button className="btn btn-sm btn-ghost" onClick={() => setConfirming(false)}>Keep</button>
      </li>
    )
  }
  return (
    <li className="grid-group-row">
      <span className="grid-group-name">{group.name}</span>
      <button className="btn btn-sm btn-ghost" onClick={() => setEditing(true)} aria-label={`Rename ${group.name}`}>Rename</button>
      <button className="btn btn-sm btn-ghost" onClick={() => setConfirming(true)} aria-label={`Delete ${group.name}`}>Delete</button>
    </li>
  )
}

function GridGroupModal({ isOpen, onClose, onCreate, groups = [], onRename, onDelete }: GridGroupModalProps) {
  const [groupName, setGroupName] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (isOpen) {
      setGroupName('')
    }
  }, [isOpen])

  const handleSubmit = useCallback(() => {
    const trimmed = groupName.trim()
    if (!trimmed) {
      inputRef.current?.focus()
      return
    }
    onCreate(trimmed)
    setGroupName('')
  }, [groupName, onCreate])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleSubmit()
    }
  }, [handleSubmit])

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Manage Groups"
      backdropClassName="grid-group-modal-overlay"
      className="grid-group-modal"
      footer={
        <div className="modal-actions">
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={handleSubmit}>Create</button>
        </div>
      }
    >
      {groups.length > 0 && onRename && onDelete && (
        <ul className="grid-group-list" aria-label="Groups">
          {groups.map(g => (
            <GroupRow key={g.id} group={g} onRename={onRename} onDelete={onDelete} />
          ))}
        </ul>
      )}
      <label htmlFor="grid-group-name-input">New group name</label>
      <input
        id="grid-group-name-input"
        data-autofocus
        ref={inputRef}
        type="text"
        className="form-input"
        placeholder="Enter group name"
        autoComplete="off"
        value={groupName}
        onChange={(e) => setGroupName(e.target.value)}
        onKeyDown={handleKeyDown}
      />
    </Modal>
  )
}

export default GridGroupModal
