# Vrac — Trazabilidad de productos a granel

Aplicación web sencilla para consultar productos por nombre o categoría y registrar el estado, la fecha de finalización y la foto de la etiqueta de cada lote. Las fechas de recepción y apertura se anotan en la etiqueta física.

## Usar la aplicación

Abre `index.html` en un navegador moderno. El catálogo incluye cinco productos de ejemplo en cada una de las cuatro categorías. Selecciona un producto para consultar el historial o añadir un registro. Puedes tomar una foto con la cámara del teléfono o seleccionar una imagen existente. Las imágenes se guardan con un nombre automático `AAAA-MM-DD_nombre_del_producto.ext` y se pueden descargar desde el historial.

Los registros y las fotos se guardan en IndexedDB en el navegador y dispositivo actuales. No se envían a ningún servicio externo. Para usar la aplicación desde más de un dispositivo o compartir los datos, hace falta configurar una integración autenticada con Google Drive o Google Sheets; esa sincronización no está incluida en esta primera versión.
