# Vrac — Traçabilité des produits en vrac

Application web pour rechercher des produits par nom, filtrer par catégorie ou afficher les lots terminés, et consulter l’historique de traçabilité.

## Utilisation

Ouvrez `index.html` dans un navigateur moderne. Le catalogue contient cinq exemples dans chacune des quatre catégories. Sélectionnez un produit pour consulter son historique ou ajouter un suivi. Les dates de réception et d’ouverture restent notées sur l’étiquette physique. À l’ajout d’un suivi, cochez « Produit terminé » uniquement si le lot est épuisé. Vous pouvez prendre une photo avec l’appareil photo du téléphone ou importer une image existante.

Les photos sont enregistrées sous un nom automatique au format `AAAA-MM-JJ_nom_du_produit.ext` et peuvent être téléchargées depuis l’historique. Une photo ne peut être supprimée que le jour de son enregistrement.

Les suivis et les photos sont conservés dans IndexedDB sur le navigateur et l’appareil actuels. Aucune donnée n’est envoyée à un service externe. Pour partager les données entre plusieurs appareils, une intégration authentifiée avec Google Drive ou Google Sheets devra être configurée.
