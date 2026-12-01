export const skuColumn = 'Variant code / SKU'
export const productColumn = 'Product variant code / SKU'
export const ingredientColumn = 'Ingredient variant code / SKU'
const itemColumns = [skuColumn, 'Name', 'Unit of measure']

export const katanaCsv = {
  products: { required: itemColumns, optional: ['Type', 'Archived', 'Sales price', 'Standard cost'] },
  materials: { required: itemColumns, optional: ['Archived', 'Standard cost'] },
  recipes: { required: [productColumn, ingredientColumn, 'Quantity'], optional: ['Product variant name', 'Ingredient variant name', 'Notes'] },
  batches: { required: [skuColumn, 'Location', 'Batch number', 'Quantity', 'Unit cost', 'Stock value'], optional: ['Expiration date'] },
  'sales-orders': { required: ['Order number', 'Customer', 'Delivery date', 'Status', skuColumn, 'Quantity', 'Unit price'], optional: ['Delivered quantity'] },
}
