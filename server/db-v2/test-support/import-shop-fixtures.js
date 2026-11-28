import { importSource, importStudent } from './import-fixtures.js'

export const shopMarkers = {
  name: '【虛構商品名稱◇】',
  description: '【虛構商品說明◇】',
  student: '【虛構背包學生◇】',
  snapshot: '【虛構購買時品名◇】',
}

export function fixtureProduct(fields = {}) {
  return { id: 'fixture-product', name: shopMarkers.name, icon: '☆', description: shopMarkers.description, price: 1.5, ...fields }
}

export function shopSource() {
  const product = fixtureProduct({ price: 2, priceUnit: 'fish', stock: 4, initialStock: 9 })
  const student = importStudent(1, {
    name: shopMarkers.student,
    bank: { balance: 100, totalEarned: 100 },
    inventory: [
      { itemId: product.id, name: shopMarkers.snapshot, icon: '◇' },
      { itemId: product.id },
    ],
  })
  const source = importSource([student])
  source.data.settings = { shop: { products: [product] }, currencyRates: { fish: 13 } }
  return source
}
