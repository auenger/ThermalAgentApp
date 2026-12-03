import { useState, type InputHTMLAttributes } from 'react'
import { ArrowUpload20Regular, Document20Regular } from '@fluentui/react-icons'

export function FileUpload({ onChange, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  const [name, setName] = useState('')
  return <span className={`file-upload ${props.disabled ? 'is-disabled' : ''}`}>
    {name ? <Document20Regular /> : <ArrowUpload20Regular />}
    <span className="file-upload-copy"><strong>{name || '选择文件'}</strong><span>{name ? '点击更换文件' : `点击选择或将文件拖入此处${props.accept ? ` · ${props.accept}` : ''}`}</span></span>
    <input {...props} type="file" aria-label={props['aria-label'] ?? '选择上传文件'} onChange={event => {
      setName(Array.from(event.target.files ?? []).map(file => file.name).join('、'))
      onChange?.(event)
    }} />
  </span>
}
