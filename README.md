# Vrac — Traçabilité des produits en vrac

Application web pour rechercher des produits par nom, filtrer par catégorie, disponibilité du stock ou date de suivi (dernière semaine ou période personnalisée), et consulter l’historique de traçabilité.

## Mode local

Ouvrez `index.html` dans un navigateur moderne. Le catalogue utilise les catégories suivantes : Boulangerie et pâtisseries ; Riz ; Céréales et graines ; Fruits secs ; Pâtes ; Thé et café ; Flocons et mueslis ; Biscuits et chocolats ; Sucres. Les produits et les photos sont conservés dans IndexedDB sur ce navigateur et cet appareil.

Les anciens catalogues local et Apps Script sont migrés au premier chargement : les produits sont reclassés dans les nouvelles catégories, les catégories personnalisées sont conservées et les catégories inscrites dans l’historique des suivis ne sont pas modifiées.

La première modification du catalogue demande de créer un mot de passe d’au moins 8 caractères; seule son empreinte est conservée sur cet appareil.

## Synchronisation Google Sheets et Drive

La version Apps Script enregistre les suivis dans une feuille Google Sheets et les photos dans des dossiers Drive classés par catégorie. L’accès `ANYONE` permet à toute personne connectée à un compte Google d’utiliser l’application. Les opérations s’exécutent sous le compte qui la déploie (`USER_DEPLOYING`) : les visiteurs peuvent consulter le catalogue et ajouter des suivis et des photos. Le viewport mobile est ajouté par `doGet()` dans `Code.gs` pour que la mise en page s’adapte aussi dans Chrome sur téléphone.

1. Avec Node.js installé, exécutez `node build-apps-script.js` à la racine du projet. Cela crée `apps-script/Index.html` en intégrant le HTML, le CSS et le JavaScript actuels.
2. Ouvrez [script.google.com](https://script.google.com/) avec le compte Google qui doit conserver les données et créez un projet.
3. Remplacez le contenu de `Code.gs` du projet par `apps-script/Code.gs`. Ajoutez un fichier HTML nommé `Index` et collez-y le contenu de `apps-script/Index.html`.
4. Dans **Paramètres du projet → Propriétés du script**, ajoutez `adminPassword` avec un mot de passe d’au moins 8 caractères. Il protège la création, la modification et la suppression du catalogue.
5. Affichez le fichier manifeste `appsscript.json` et remplacez son contenu par `apps-script/appsscript.json`.
6. Choisissez **Déployer → Nouveau déploiement → Application web**. Exécutez-la en tant que vous-même et limitez l’accès à toute personne connectée à un compte Google (`ANYONE`). Déployez, autorisez l’accès demandé à Drive et Sheets, puis ouvrez l’URL fournie.

Au premier chargement, l’application crée le dossier Drive `Traçabilité Vrac`, ses sous-dossiers de catégories et le classeur `Traçabilité Vrac — Suivi`. Elle initialise aussi l’onglet `Catalogue`, qui conserve les catégories et les produits. L’URL du classeur apparaît dans le pied de page de l’application.

Les données déjà enregistrées en mode local ne sont pas transférées automatiquement vers Google. Elles restent dans le navigateur d’origine.

## Photos

Les photos sont nommées `nom_du_produit_AAAA-MM-JJ.ext`. En cas de doublon dans un même dossier, un suffixe `(1)`, `(2)`, etc. est ajouté avant l’extension. Elles peuvent être prises avec l’appareil photo du téléphone ou importées. Dans le mode Apps Script, elles sont stockées dans Drive et reliées à leur ligne Sheets; l’historique charge au maximum les trois aperçus les plus récents par produit. Une photo ne peut être supprimée que le jour de son enregistrement.

Les images sont converties en JPEG à 85 % de qualité et leur plus grand côté est limité à 2048 px pour accélérer l’envoi; le recadrage ne conserve que la zone choisie. Si une image non réduite devient plus volumineuse après conversion, l’original est conservé. La limite de 8 Mo s’applique après la préparation de la photo.

Dans la version Apps Script, le suivi et sa photo sont d’abord enregistrés dans IndexedDB sur l’appareil, puis envoyés à Google en arrière-plan. Les éléments en attente restent visibles et sont réessayés à la reconnexion ou à la prochaine ouverture. Jusqu’à la confirmation de Google, la photo n’existe que sur cet appareil. Une fois l’envoi terminé, une notification « Envoyé sur Google Drive » s’affiche et une copie locale des 60 photos les plus récentes est conservée pour afficher l’historique sans attendre Drive.

Un suivi ne peut être supprimé que le jour de sa création (contrôlé aussi côté serveur). Un suivi encore en attente d’envoi peut être supprimé : son envoi est alors annulé.

Chaque suivi représente une boîte terminée et ne peut être enregistré sans une photo de l’étiquette et une date de fin. Cette date est préremplie avec la date du jour au format `JJ/MM/AAAA`, reste modifiable et s’enregistre en format ISO dans Sheets. La case « Il ne reste aucune autre boîte en stock » est indépendante; le dernier suivi détermine si le produit apparaît comme sans stock. Pour les anciennes lignes, l’état historique « terminé » est conservé comme « sans stock » lors de la migration.
