import config from './customization.json'

type Customization = {
  contactCategory: { label: string; options: { value: string; label: string }[] } | null
  receiptInspectionDefault: '' | 'accept' | 'quarantine'
}

export const customization = config as Customization

export function contactCategoryLabel(value: string): string {
  return customization.contactCategory?.options.find(option => option.value === value)?.label ?? value
}
