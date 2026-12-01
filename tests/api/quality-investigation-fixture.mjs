export async function failedIngredient(command, state, tag = 'QA') {
  const today = new Date().toISOString().slice(0, 10)
  const evidence = name => ({ name, contentType: 'text/plain', base64: Buffer.from(name).toString('base64') })
  const inputBin = await command('location.save', { name: `Ingredients ${tag}` })
  const outputBin = await command('location.save', { name: `Finished goods ${tag}` })
  const ingredient = await command('item.save', { sku: `RAW-${tag}`, name: `Ingredient ${tag}`, kind: 'buy', baseUnit: 'each' })
  const product = await command('item.save', { sku: `MIX-${tag}`, name: `Mix ${tag}`, kind: 'make', baseUnit: 'each' })
  const supplier = await command('party.save', { kind: 'supplier', name: `Ingredient supplier ${tag}` })
  const customers = []
  for (const name of ['North Market', 'South Market', 'Other Market']) {
    customers.push(await command('party.save', { kind: 'customer', name: `${name} ${tag}` }))
  }
  await command('bom.revise', { itemId: product.id, components: [{ itemId: ingredient.id, quantity: '1' }] })
  let po = await command('po.draft', { supplierId: supplier.id, expectedDate: today, reason: 'Two ingredient lots', lines: [{ itemId: ingredient.id, quantity: '5', unitPrice: '2' }] })
  po = await command('po.approve', { poId: po.id, version: po.version })
  const receive = async (lot, quantity) => (await command('receipt.create', { poId: po.id, supplierReference: lot, lines: [
    { lineId: po.lines[0].id, quantity, locationId: inputBin.id, lot, inspection: 'accept' },
  ] })).lines[0].lotId
  const sourceCode = `INGREDIENT-A-${tag}`, unrelatedCode = `INGREDIENT-B-${tag}`
  const sourceId = await receive(sourceCode, '3'), unrelatedId = await receive(unrelatedCode, '2')
  const approveCertificate = async (itemId, lotId, declaredLot, name) => {
    const doc = await command('certificate.prepare', { itemId, lotId, declaredLot, documentVersion: 'A', type: 'coa', issuer: 'Lot laboratory',
      expiresOn: `${Number(today.slice(0, 4)) + 1}-12-31`, evidence: evidence(name) })
    return command('certificate.approve', { certificateId: doc.id, version: doc.version, note: 'Reviewed lot certificate' })
  }
  const certificate = await approveCertificate(ingredient.id, sourceId, sourceCode, 'ingredient-certificate.txt')
  const unrelatedCertificate = await approveCertificate(ingredient.id, unrelatedId, unrelatedCode, 'other-certificate.txt')
  let work = await command('wo.draft', { itemId: product.id, quantity: '4', requiredBy: today, reason: 'Exact ingredient genealogy' })
  work = await command('wo.release', { workOrderId: work.id, version: work.version })
  work = await command('wo.issue', { workOrderId: work.id, lines: [{ itemId: ingredient.id, locationId: inputBin.id, quantity: '4' }] })
  const { movements } = await state()
  const affectedOutput = `MIX-A-${tag}`, unrelatedOutput = `MIX-B-${tag}`
  for (const [lotId, lot, quantity] of [[sourceId, affectedOutput, '3'], [unrelatedId, unrelatedOutput, '1']]) {
    const issue = movements.find(m => m.kind === 'issue' && m.lotId === lotId)
    work = await command('wo.output', { workOrderId: work.id, version: work.version, quantity, lot, locationId: outputBin.id, allocations: [{ movementId: issue.id, quantity }] })
  }
  await command('wo.close', { workOrderId: work.id, version: work.version })
  const { lots } = await state()
  const affected = lots.find(l => l.code === affectedOutput), unrelated = lots.find(l => l.code === unrelatedOutput)
  const shipmentCertificate = await approveCertificate(product.id, affected.id, affected.code, 'shipment-certificate.txt')
  const ship = async (customer, lotId) => {
    let order = await command('so.quote', { customerId: customer.id, promiseDate: today, lines: [{ itemId: product.id, quantity: '1', unitPrice: '8' }] })
    order = await command('so.confirm', { orderId: order.id, version: order.version })
    let shipment = await command('shipment.pick', { orderId: order.id, lines: [{ lineId: order.lines[0].id, locationId: outputBin.id, quantity: '1', lotId }] })
    shipment = await command('shipment.pack', { shipmentId: shipment.id, version: shipment.version, packages: 1 })
    return command('shipment.ship', { shipmentId: shipment.id, version: shipment.version, carrier: 'UPS' })
  }
  const unrelatedShipment = await ship(customers[2], unrelated.id)
  await command('certificate.requirements', { itemId: product.id, types: ['coa'], note: 'Cite the exact version at shipment.' })
  const shipments = [await ship(customers[0], affected.id), await ship(customers[1], affected.id)]
  await command('certificate.revoke', { certificateId: shipmentCertificate.id, version: shipmentCertificate.version, note: 'Keep the historical shipment reference.' })

  let plan = await command('quality.plan.save', { itemId: ingredient.id, stage: 'receipt', name: `Ingredient moisture ${tag}`, sampleSize: '2',
    measurements: [{ name: 'Moisture', unit: '%', target: '4', lower: '3', upper: '5' }] })
  plan = await command('quality.plan.approve', { planId: plan.id, version: plan.version })
  const inspect = (lotId, name, samples) => command('quality.inspect', { planId: plan.id, planVersion: plan.version, lotId, evidence: [evidence(name)], samples: { Moisture: samples } })
  const passing = await inspect(unrelatedId, 'passing-samples.txt', ['4', '4'])
  const unrelatedInspection = await inspect(unrelatedId, 'unrelated-samples.txt', ['6', '4'])
  const prior = await inspect(sourceId, 'earlier-samples.txt', ['6', '4'])
  const failed = await inspect(sourceId, 'failed-samples.txt', ['7', '4'])
  return { failed, prior, passing, certificate, shipmentCertificate, shipments, customers, sourceId, sourceCode, affected, inputBin,
    unrelated, unrelatedId, unrelatedCode, unrelatedCertificate, unrelatedShipment, unrelatedInspection }
}
