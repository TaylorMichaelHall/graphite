import type { S3Config } from '../shared/types.ts'

export const emptyS3: S3Config = {
  endpoint: '',
  region: '',
  bucket: '',
  prefix: '',
  accessKeyId: '',
  secretAccessKey: '',
}

const FIELDS: [keyof S3Config, string, string][] = [
  ['endpoint', 'Endpoint', 'Leave empty for Amazon S3'],
  ['region', 'Region', 'us-east-1'],
  ['bucket', 'Bucket', ''],
  ['prefix', 'Folder in bucket', 'Optional'],
  ['accessKeyId', 'Access key ID', ''],
  ['secretAccessKey', 'Secret access key', ''],
]

export function S3Fields({ value, onChange }: { value: S3Config; onChange: (v: S3Config) => void }) {
  return (
    <div className="s3-form">
      {FIELDS.map(([k, label, hint]) => (
        <label className="field" key={k}>
          <span>{label}</span>
          <input
            type={k === 'secretAccessKey' ? 'password' : 'text'}
            value={value[k]}
            placeholder={hint}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => onChange({ ...value, [k]: e.target.value })}
          />
        </label>
      ))}
    </div>
  )
}
