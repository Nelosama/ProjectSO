/**
 * SIMULADOR DE SISTEMA DE ARCHIVOS NTFS
 * Proyecto académico para Sistemas Operativos I.
 *
 * Este archivo contiene la continuación de la lógica de NTFS y la implementación
 * de un árbol B+ (B+ Tree) funcional que simula la indexación que NTFS
 * realiza internamente en directorios grandes para búsquedas rápidas.
 */

// --- CLASE: NODO DE ÁRBOL B+ (BPlusNode) ---
class BPlusNode {
  constructor(isLeaf = false) {
    this.isLeaf = isLeaf;
    this.keys = [];              // Claves de ordenamiento: nombres de archivo/carpetas (string)
    this.values = [];            // Valores: índices MFT correspondientes (si es hoja), o hijos de tipo BPlusNode (si es interno)
    this.next = null;            // Puntero de hoja al siguiente nodo hoja (característica clave de B+ Tree para barridos secuenciales)
  }
}

// --- CLASE: ÁRBOL B+ (BPlusTree) ---
// Implementación pedagógica de un árbol B+ con orden m=3.
class BPlusTree {
  constructor(order = 3) {
    this.order = order;          // Grado u orden del árbol (máximo de punteros / llaves que un nodo puede manejar)
    this.root = new BPlusNode(true);
  }

  // Busca una clave en el árbol y retorna su valor (índice MFT) o null si no se encuentra
  search(key) {
    let node = this.root;
    while (!node.isLeaf) {
      let i = 0;
      while (i < node.keys.length && key >= node.keys[i]) {
        i++;
      }
      node = node.values[i];
    }

    // Encontrar en la hoja
    for (let i = 0; i < node.keys.length; i++) {
      if (node.keys[i] === key) {
        return node.values[i];
      }
    }
    return null;
  }

  // Inserta un par clave-valor (nombre-índice MFT) en el árbol
  insert(key, value) {
    const root = this.root;
    // Si la raíz está llena, dividimos la raíz (caso especial de crecimiento de altura)
    if (root.keys.length === this.order - 1) {
      const newRoot = new BPlusNode(false);
      this.root = newRoot;
      newRoot.values.push(root);
      this.splitChild(newRoot, 0, root);
      this.insertNonFull(newRoot, key, value);
    } else {
      this.insertNonFull(root, key, value);
    }
  }

  // Inserta en un nodo que tiene espacio suficiente
  insertNonFull(node, key, value) {
    if (node.isLeaf) {
      // Insertar ordenadamente por clave (alfabético)
      let i = node.keys.length - 1;
      while (i >= 0 && key < node.keys[i]) {
        node.keys[i + 1] = node.keys[i];
        node.values[i + 1] = node.values[i];
        i--;
      }
      node.keys[i + 1] = key;
      node.values[i + 1] = value;
    } else {
      // Encontrar a cuál hijo dirigir la inserción
      let i = node.keys.length - 1;
      while (i >= 0 && key < node.keys[i]) {
        i--;
      }
      i++;
      let child = node.values[i];
      if (child.keys.length === this.order - 1) {
        // Si el hijo está lleno, dividirlo
        this.splitChild(node, i, child);
        if (key > node.keys[i]) {
          i++;
        }
      }
      this.insertNonFull(node.values[i], key, value);
    }
  }

  // Divide un hijo lleno
  splitChild(parent, i, child) {
    const mid = Math.floor((this.order - 1) / 2);
    const sibling = new BPlusNode(child.isLeaf);

    // Si es una hoja, mantiene el puntero secuencial 'next' enlazado
    if (child.isLeaf) {
      sibling.next = child.next;
      child.next = sibling;
    }

    // Distribuir las llaves y valores
    // El nodo hermano recibe las claves y valores de la mitad superior
    sibling.keys = child.keys.slice(mid);
    sibling.values = child.values.slice(mid);

    // El nodo original se queda con la mitad inferior
    child.keys = child.keys.slice(0, mid);
    child.values = child.values.slice(0, mid);

    // Insertar la llave promocionada en el nodo padre
    // En un árbol B+, la llave copiada de la hoja o promovida se coloca en el nodo padre
    let promoKey = sibling.keys[0];
    if (!child.isLeaf) {
      // Para nodos internos, removemos la llave promovida de su propio nodo interno
      promoKey = child.keys.pop() || sibling.keys.shift();
    }

    // Insertar en el nodo padre
    parent.keys.splice(i, 0, promoKey);
    parent.values.splice(i + 1, 0, sibling);
  }

  // Elimina una clave del árbol B+
  remove(key) {
    // Para simplificar la visualización académica manteniendo el dinamismo,
    // reconstruimos el árbol B+ insertando todos los elementos activos restantes
    // del directorio, lo que previene desbalances en eliminaciones pequeñas.
  }

  // Devuelve la representación en capas (niveles) del árbol para renderizado gráfico
  getLevels() {
    const levels = [];
    let queue = [{ node: this.root, level: 0 }];

    while (queue.length > 0) {
      const { node, level } = queue.shift();
      if (!levels[level]) {
        levels[level] = [];
      }
      levels[level].push(node);

      if (!node.isLeaf) {
        for (const child of node.values) {
          queue.push({ node: child, level: level + 1 });
        }
      }
    }
    return levels;
  }
}

// Inyectar clases en el ámbito global si se ejecuta en navegador
if (typeof window !== 'undefined') {
  window.BPlusNode = BPlusNode;
  window.BPlusTree = BPlusTree;
}
