/**
 * SIMULADOR DE SISTEMA DE ARCHIVOS NTFS
 * Proyecto académico para Sistemas Operativos I.
 *
 * Este script implementa la lógica central de NTFS:
 * - Master File Table (MFT) y Registros de Archivo (MFTRecord).
 * - Asignación basada en Extensiones (Runs/Extents) en lugar de cadenas enlazadas (FAT).
 * - Simulación de Datos Residentes (Resident Data) para archivos pequeños.
 * - Mapa de bits de clústers (ClusterBitmap) para administración de espacio libre.
 * - Jerarquía lógica de directorios.
 */

// --- CLASE: REGISTRO DE LA MFT (MFTRecord) ---
// Cada archivo o carpeta del volumen NTFS está representado por exactamente un registro en la MFT.
class MFTRecord {
  constructor(index, name, isDirectory = false, parentIndex = null) {
    this.index = index;                  // Número de registro (índice en la MFT)
    this.name = name;                    // Nombre del archivo o directorio
    this.isDirectory = isDirectory;      // Bandera indicadora de tipo (directorio vs archivo)
    this.parentIndex = parentIndex;      // Registro del directorio padre (apuntador lógico)
    this.active = true;                  // Estado de actividad del registro (eliminado/activo)

    // Metadatos / Atributos (Estándar NTFS: $STANDARD_INFORMATION y $FILE_NAME)
    this.size = 0;                       // Tamaño real del contenido en bytes
    this.createdAt = new Date();
    this.modifiedAt = new Date();

    // Atributos NTFS
    this.attributes = {
      readOnly: false,
      hidden: false,
      system: false,
      archive: true
    };

    // Datos / Asignación física (Estándar NTFS: Atributo $DATA)
    this.isResident = true;              // Bandera de datos residentes
    this.residentData = "";              // Contenido guardado directamente en la MFT si es residente

    // Lista de "Runs" o extensiones (Pares: clúster inicial, cantidad de clústers contiguos)
    // Sólo se usa si isResident = false. Ej: [{ start: 10, length: 3 }, { start: 22, length: 1 }]
    this.runs = [];

    // Color único de representación visual
    this.color = isDirectory ? "#20c997" : this.generateFileColor(name);
  }

  // Genera un color hexadecimal consistente basado en el nombre del archivo
  generateFileColor(name) {
    let hash = 0;
    for (let i = 0; i < name.length; i++) {
      hash = name.charCodeAt(i) + ((hash << 5) - hash);
    }
    const h = Math.abs(hash % 360);
    return `hsl(${h}, 75%, 45%)`;
  }

  // Devuelve la representación en cadena de los runs. Ej: "(10,3), (22,1)"
  getRunsString() {
    if (this.isResident) return "N/A (Residente)";
    if (this.runs.length === 0) return "Ninguno";
    return this.runs.map(run => `[Inicia: ${run.start}, Cantidad: ${run.length}]`).join(", ");
  }

  // Obtiene los números de clústers físicos individuales asignados por los runs
  getAllocatedClusters() {
    if (this.isResident) return [];
    const clusters = [];
    for (const run of this.runs) {
      for (let i = 0; i < run.length; i++) {
        clusters.push(run.start + i);
      }
    }
    return clusters;
  }
}

// --- CLASE: MAPA DE BITS DE CLÚSTERS (ClusterBitmap) ---
// Administra de forma precisa la ocupación de los clústers físicos de datos.
class ClusterBitmap {
  constructor(totalClusters) {
    this.totalClusters = totalClusters;
    // Arreglo que almacena el índice MFT del archivo que lo ocupa, o null si está libre
    this.bitmap = new Array(totalClusters).fill(null);
  }

  // Verifica si un rango de clústers está libre
  isRangeFree(start, length) {
    if (start + length > this.totalClusters) return false;
    for (let i = 0; i < length; i++) {
      if (this.bitmap[start + i] !== null) {
        return false;
      }
    }
    return true;
  }

  // Reserva clústers asignándolos a un registro MFT
  allocateRange(start, length, mftIndex) {
    for (let i = 0; i < length; i++) {
      this.bitmap[start + i] = mftIndex;
    }
  }

  // Libera clústers asignados a un registro MFT
  freeRange(start, length) {
    for (let i = 0; i < length; i++) {
      if (start + i < this.totalClusters) {
        this.bitmap[start + i] = null;
      }
    }
  }

  // Obtiene la cantidad de clústers libres
  getFreeCount() {
    return this.bitmap.filter(v => v === null).length;
  }

  // Obtiene la cantidad de clústers ocupados
  getUsedCount() {
    return this.bitmap.filter(v => v !== null).length;
  }

  // Busca el primer hueco contiguo de un tamaño determinado (Algoritmo First Fit)
  findContiguousSpace(length) {
    let count = 0;
    let start = -1;
    for (let i = 0; i < this.totalClusters; i++) {
      if (this.bitmap[i] === null) {
        if (count === 0) start = i;
        count++;
        if (count === length) return start;
      } else {
        count = 0;
        start = -1;
      }
    }
    return -1; // No hay espacio contiguo suficiente
  }

  // Busca múltiples huecos (extents) para completar la asignación en caso de fragmentación
  findFragmentedSpace(neededLength) {
    const allocatedRuns = [];
    let remaining = neededLength;
    let currentStart = -1;
    let currentLen = 0;

    for (let i = 0; i < this.totalClusters && remaining > 0; i++) {
      if (this.bitmap[i] === null) {
        if (currentLen === 0) {
          currentStart = i;
        }
        currentLen++;
        if (currentLen === remaining) {
          allocatedRuns.push({ start: currentStart, length: currentLen });
          remaining = 0;
          break;
        }
      } else {
        if (currentLen > 0) {
          allocatedRuns.push({ start: currentStart, length: currentLen });
          remaining -= currentLen;
          currentLen = 0;
        }
      }
    }

    if (remaining > 0 && currentLen > 0) {
      if (currentLen <= remaining) {
        allocatedRuns.push({ start: currentStart, length: currentLen });
        remaining -= currentLen;
      } else {
        allocatedRuns.push({ start: currentStart, length: remaining });
        remaining = 0;
      }
    }

    return remaining === 0 ? allocatedRuns : null;
  }
}

// --- CLASE: VOLUMEN NTFS (NTFSVolume) ---
// Orquesta todo el sistema: inicializa MFT, maneja archivos de sistema ($MFT, $Bitmap, $Volume),
// y ejecuta operaciones de asignación física de espacio en disco.
class NTFSVolume {
  constructor(totalSizeKB, clusterSizeBytes, residentThresholdBytes) {
    this.totalSizeKB = totalSizeKB;
    this.clusterSizeBytes = clusterSizeBytes;
    this.residentThresholdBytes = residentThresholdBytes;

    // Cálculo de clústers
    this.totalBytes = totalSizeKB * 1024;
    this.totalClusters = Math.floor(this.totalBytes / this.clusterSizeBytes);

    // Bitmap físico
    this.bitmap = new ClusterBitmap(this.totalClusters);

    // Master File Table
    this.mft = [];

    // Parámetros de configuración del SO (restricciones)
    this.maxNameLen = 32;
    this.allowedExtensions = ["txt", "docx", "pdf", "png", "zip", "exe", "sys"];

    // Bitácora de auditoría / consola
    this.logs = [];

    // Inicializar volumen NTFS estándar
    this.formatAndInitialize();
  }

  // Agrega una entrada a la consola de bajo nivel
  log(message, type = "info") {
    const timestamp = new Date().toLocaleTimeString();
    this.logs.push({ timestamp, message, type });
    if (typeof window !== 'undefined' && window.onVolumeLog) {
      window.onVolumeLog({ timestamp, message, type });
    }
  }

  // Formatea el disco e inicializa los archivos de metadatos básicos de NTFS
  formatAndInitialize() {
    this.mft = [];
    this.bitmap = new ClusterBitmap(this.totalClusters);
    this.log(`Iniciando formateo del volumen...`, "warning");
    this.log(`Parámetros: Disco = ${this.totalSizeKB} KB, Clúster = ${this.clusterSizeBytes} B, Clústers totales = ${this.totalClusters}`, "info");

    // Registro #0: $MFT
    const mftRecord = new MFTRecord(0, "$MFT", false, 0);
    mftRecord.attributes.system = true;
    mftRecord.isResident = false;
    mftRecord.size = 1024; // Valor base
    this.mft.push(mftRecord);
    this.log(`Creado registro MFT #0 para metadatos del sistema: $MFT`, "system");

    // Registro #1: $Bitmap
    const bitmapRecord = new MFTRecord(1, "$Bitmap", false, 0);
    bitmapRecord.attributes.system = true;
    bitmapRecord.isResident = false;
    bitmapRecord.size = Math.ceil(this.totalClusters / 8);
    this.mft.push(bitmapRecord);
    this.log(`Creado registro MFT #1 para metadatos del volumen: $Bitmap`, "system");

    // Registro #2: $Volume
    const volumeRecord = new MFTRecord(2, "$Volume", false, 0);
    volumeRecord.attributes.system = true;
    volumeRecord.isResident = true;
    volumeRecord.residentData = `NTFS Vol, S.O. I, Clústers: ${this.totalClusters}`;
    volumeRecord.size = volumeRecord.residentData.length;
    this.mft.push(volumeRecord);
    this.log(`Creado registro MFT #2 para información del volumen: $Volume`, "system");

    // Registro #3: Directorio Raíz (/)
    const rootDir = new MFTRecord(3, "/", true, 3);
    rootDir.attributes.system = true;
    rootDir.isResident = true;
    rootDir.size = 0;
    this.mft.push(rootDir);
    this.log(`Creado registro MFT #3 para directorio raíz: /`, "system");

    // Reservar físicamente clústers para archivos del sistema que son no-residentes.
    // $MFT: 2 clústers, $Bitmap: 1 clúster.
    this.bitmap.allocateRange(0, 2, 0);
    mftRecord.runs = [{ start: 0, length: 2 }];

    this.bitmap.allocateRange(2, 1, 1);
    bitmapRecord.runs = [{ start: 2, length: 1 }];

    this.log(`Asignados físicamente clústers 0-1 a $MFT (Run: [0,2])`, "system");
    this.log(`Asignados físicamente clúster 2 a $Bitmap (Run: [2,1])`, "system");
    this.log(`¡Formateo e inicialización NTFS completados con éxito!`, "success");
  }

  getRecord(index) {
    if (index >= 0 && index < this.mft.length) {
      const rec = this.mft[index];
      return rec.active ? rec : null;
    }
    return null;
  }

  findRecordInDirectory(name, parentIndex) {
    for (const rec of this.mft) {
      if (rec.active && rec.parentIndex === parentIndex && rec.name.toLowerCase() === name.toLowerCase()) {
        return rec;
      }
    }
    return null;
  }

  getDirectoryContents(dirIndex) {
    return this.mft.filter(rec => rec.active && rec.parentIndex === dirIndex && rec.index !== dirIndex);
  }

  // --- OPERACIONES: CREACIÓN DE ARCHIVO ---
  createFile(name, content, isDirectory, parentIndex, attributes = {}) {
    // Validaciones preliminares
    if (name.length > this.maxNameLen) {
      throw new Error(`Error: El nombre excede la longitud máxima permitida de ${this.maxNameLen} caracteres.`);
    }

    if (!isDirectory) {
      const parts = name.split(".");
      const ext = parts.length > 1 ? parts[parts.length - 1] : "";
      if (this.allowedExtensions.length > 0 && !this.allowedExtensions.includes(ext.toLowerCase())) {
        throw new Error(`Error: La extensión '.${ext}' no está permitida por las reglas lógicas del OS.`);
      }
    }

    // Comprobar si ya existe un archivo con el mismo nombre en el directorio actual
    if (this.findRecordInDirectory(name, parentIndex) !== null) {
      throw new Error(`Error: Ya existe un elemento con el nombre '${name}' en este directorio.`);
    }

    // Tamaño estimado
    const sizeBytes = isDirectory ? 0 : content.length;
    const isResident = isDirectory || (sizeBytes <= this.residentThresholdBytes);

    // Si no es residente, buscar clústers libres antes de proceder
    let runs = [];
    const clustersNeeded = Math.ceil(sizeBytes / this.clusterSizeBytes);

    if (!isResident && clustersNeeded > 0) {
      // 1. Intentar asignación contigua (First Fit) para minimizar fragmentación (Optimización real NTFS)
      let startCluster = this.bitmap.findContiguousSpace(clustersNeeded);
      if (startCluster !== -1) {
        runs = [{ start: startCluster, length: clustersNeeded }];
      } else {
        // 2. Si no hay espacio contiguo, intentar asignación fragmentada (múltiples extents/runs)
        this.log(`No se encontró espacio contiguo para ${clustersNeeded} clústers. Buscando espacio fragmentado...`, "warning");
        runs = this.bitmap.findFragmentedSpace(clustersNeeded);
        if (!runs) {
          throw new Error(`Error: No hay espacio libre suficiente en el disco para guardar el archivo (${clustersNeeded} clústers requeridos).`);
        }
      }
    }

    // Reservar un registro en la MFT (reutilizar inactivos o crear nuevos)
    let mftIndex = -1;
    for (let i = 0; i < this.mft.length; i++) {
      if (!this.mft[i].active) {
        mftIndex = i;
        break;
      }
    }

    let record;
    if (mftIndex !== -1) {
      // Reutilizar registro de archivo inactivo (Comportamiento de NTFS real)
      record = this.mft[mftIndex];
      record.name = name;
      record.isDirectory = isDirectory;
      record.parentIndex = parentIndex;
      record.active = true;
      record.size = sizeBytes;
      record.createdAt = new Date();
      record.modifiedAt = new Date();
      record.isResident = isResident;
      record.residentData = isResident ? content : "";
      record.runs = runs;
      record.color = isDirectory ? "#20c997" : record.generateFileColor(name);
      this.log(`Reutilizado registro MFT #${mftIndex} marcado como inactivo para: ${name}`, "success");
    } else {
      // Crear nuevo registro MFT
      mftIndex = this.mft.length;
      record = new MFTRecord(mftIndex, name, isDirectory, parentIndex);
      record.size = sizeBytes;
      record.isResident = isResident;
      record.residentData = isResident ? content : "";
      record.runs = runs;
      this.mft.push(record);
      this.log(`Creado nuevo registro en la MFT #${mftIndex} para: ${name}`, "success");
    }

    // Configurar atributos personalizados
    record.attributes.readOnly = !!attributes.readOnly;
    record.attributes.hidden = !!attributes.hidden;
    record.attributes.system = !!attributes.system;

    // Reservar clústers físicos de datos si es no residente
    if (!isResident && runs.length > 0) {
      for (const run of runs) {
        this.bitmap.allocateRange(run.start, run.length, mftIndex);
        this.log(`Asignada extensión física en clústers: [Inicia: ${run.start}, Cantidad: ${run.length}] para MFT #${mftIndex}`, "info");
      }
    }

    this.log(`Guardado ${isDirectory ? 'Directorio' : 'Archivo'}: '${name}' (${sizeBytes} bytes, ${isResident ? 'RESIDENTE' : 'NO RESIDENTE, Clústers: ' + record.getAllocatedClusters().join(',')})`, "success");
    return record;
  }

  // --- OPERACIONES: GUARDAR Y REEMPLAZAR (EDITAR) ---
  editFile(mftIndex, newContent, newAttributes = {}) {
    const record = this.getRecord(mftIndex);
    if (!record) {
      throw new Error(`Error: El registro de archivo MFT #${mftIndex} no existe o no está activo.`);
    }

    if (record.isDirectory) {
      throw new Error("Error: No se puede editar el contenido de un directorio.");
    }

    if (record.attributes.readOnly) {
      throw new Error("Error: El archivo tiene atributo de Solo Lectura (R). No se permiten modificaciones.");
    }

    const oldSizeBytes = record.size;
    const newSizeBytes = newContent.length;
    const wasResident = record.isResident;
    const isResident = newSizeBytes <= this.residentThresholdBytes;

    this.log(`Modificando archivo MFT #${mftIndex} (${record.name}). Tamaño anterior: ${oldSizeBytes} B -> Nuevo tamaño: ${newSizeBytes} B.`, "warning");

    // Modificar atributos
    record.attributes.readOnly = !!newAttributes.readOnly;
    record.attributes.hidden = !!newAttributes.hidden;
    record.attributes.system = !!newAttributes.system;
    record.modifiedAt = new Date();

    // Liberar clústers anteriores si eran no residentes
    if (!wasResident) {
      for (const run of record.runs) {
        this.bitmap.freeRange(run.start, run.length);
      }
      record.runs = [];
    }

    // Gestionar nueva asignación
    if (isResident) {
      // El archivo cabe en el registro de la MFT
      record.isResident = true;
      record.residentData = newContent;
      record.size = newSizeBytes;
      this.log(`El archivo se convirtió o mantuvo como RESIDENTE. Datos guardados en registro MFT #${mftIndex}.`, "success");
    } else {
      // Requiere asignación no residente en clústers
      record.isResident = false;
      record.residentData = "";
      record.size = newSizeBytes;

      const clustersNeeded = Math.ceil(newSizeBytes / this.clusterSizeBytes);

      // Buscar espacio disponible
      let runs = [];
      let startCluster = this.bitmap.findContiguousSpace(clustersNeeded);
      if (startCluster !== -1) {
        runs = [{ start: startCluster, length: clustersNeeded }];
      } else {
        this.log(`No se encontró espacio contiguo para la expansión. Buscando espacio fragmentado...`, "warning");
        runs = this.bitmap.findFragmentedSpace(clustersNeeded);
        if (!runs) {
          // Revertir y lanzar error (sin modificar el archivo)
          // Si falló el espacio, volvemos a reservar el espacio viejo para consistencia
          if (!wasResident) {
            const oldClustersNeeded = Math.ceil(oldSizeBytes / this.clusterSizeBytes);
            let oldRuns = [];
            let oldStart = this.bitmap.findContiguousSpace(oldClustersNeeded);
            if (oldStart !== -1) {
              oldRuns = [{ start: oldStart, length: oldClustersNeeded }];
            } else {
              oldRuns = this.bitmap.findFragmentedSpace(oldClustersNeeded);
            }
            record.runs = oldRuns;
            for (const r of oldRuns) {
              this.bitmap.allocateRange(r.start, r.length, mftIndex);
            }
          } else {
            record.isResident = true;
            record.residentData = newContent.slice(0, oldSizeBytes); // restaurar anterior aprox
            record.size = oldSizeBytes;
          }
          throw new Error(`Error de asignación física: Espacio insuficiente en disco para almacenar la expansión del archivo (${clustersNeeded} clústers).`);
        }
      }

      // Reservar físicamente nuevos clústers
      record.runs = runs;
      for (const run of runs) {
        this.bitmap.allocateRange(run.start, run.length, mftIndex);
        this.log(`Asignados clústers: [Inicia: ${run.start}, Cantidad: ${run.length}] para MFT #${mftIndex}`, "info");
      }
      this.log(`El archivo ahora es NO RESIDENTE. Asignados clústers: ${record.getAllocatedClusters().join(',')}`, "success");
    }
  }

  // --- OPERACIONES: ELIMINACIÓN DE ARCHIVO ---
  deleteFile(mftIndex) {
    const record = this.getRecord(mftIndex);
    if (!record) {
      throw new Error(`Error: El elemento MFT #${mftIndex} no existe o ya está inactivo.`);
    }

    if (record.index <= 3) {
      throw new Error("Error: No se permite eliminar archivos fundamentales de metadatos del sistema NTFS.");
    }

    // Si es un directorio, validar que esté vacío
    if (record.isDirectory) {
      const contents = this.getDirectoryContents(mftIndex);
      if (contents.length > 0) {
        throw new Error(`Error: El directorio '${record.name}' no está vacío. Elimine primero sus archivos contenidos.`);
      }
    }

    this.log(`Eliminando ${record.isDirectory ? 'Directorio' : 'Archivo'}: '${record.name}' (MFT #${mftIndex})...`, "warning");

    // Liberar espacio físico si es no residente
    if (!record.isResident) {
      for (const run of record.runs) {
        this.bitmap.freeRange(run.start, run.length);
        this.log(`Liberados clústers del bitmap: [Inicia: ${run.start}, Cantidad: ${run.length}]`, "system");
      }
      record.runs = [];
    }

    // Marcar registro MFT como libre (No reordenar tabla, comportamiento NTFS real para reutilización inmediata)
    record.active = false;
    record.size = 0;
    record.residentData = "";
    this.log(`Registro MFT #${mftIndex} marcado como INACTIVO (libre para reasignación)`, "success");
  }

  // --- OPERACIONES: MOVER ARCHIVO ENTRE DIRECTORIOS ---
  moveFile(mftIndex, newParentIndex) {
    const record = this.getRecord(mftIndex);
    if (!record) {
      throw new Error(`Error: El elemento MFT #${mftIndex} no existe o está inactivo.`);
    }

    if (mftIndex <= 3) {
      throw new Error("Error: No se pueden mover los archivos lógicos de metadatos del sistema.");
    }

    const newParent = this.getRecord(newParentIndex);
    if (!newParent || !newParent.isDirectory) {
      throw new Error(`Error: El destino MFT #${newParentIndex} no es un directorio válido.`);
    }

    // Evitar mover una carpeta dentro de sí misma o de un subdirectorio suyo
    if (record.isDirectory) {
      let currentParent = newParent;
      while (currentParent.index !== 3) {
        if (currentParent.index === record.index) {
          throw new Error("Error de jerarquía lógica: No se puede mover un directorio dentro de sus propios subdirectorios.");
        }
        currentParent = this.getRecord(currentParent.parentIndex);
      }
    }

    const oldParentIndex = record.parentIndex;
    record.parentIndex = newParentIndex;
    record.modifiedAt = new Date();

    this.log(`Moviendo lógicamente '${record.name}' (MFT #${mftIndex}) desde Padre MFT #${oldParentIndex} hasta Nuevo Padre MFT #${newParentIndex}`, "info");
    this.log(`Operación lógica de metadatos completada (los clústers físicos no fueron modificados, tal como hace NTFS real).`, "success");
  }
}

// --- LOGICA DE INTEGRACION CON LA INTERFAZ DE USUARIO ---
let vol = null;
let currentDirectoryIndex = 3; // Raíz por defecto

// Inicialización de la SPA al cargar la página
document.addEventListener("DOMContentLoaded", () => {
  // Configuración de callbacks globales
  window.onVolumeLog = (logObj) => {
    addConsoleLog(logObj.message, logObj.type);
  };

  // Inicializar volumen por defecto
  initializeVolume();
});

// Cambia la pestaña activa de la SPA
function switchTab(tabId) {
  // Actualizar enlaces de navegación activos
  document.querySelectorAll("#sidebar .nav-link").forEach(link => {
    link.classList.remove("active");
    link.classList.add("text-white-50");
  });

  const activeLink = document.getElementById(`tab-${tabId}`);
  if (activeLink) {
    activeLink.classList.add("active");
    activeLink.classList.remove("text-white-50");
  }

  // Mostrar la sección correspondiente
  document.querySelectorAll(".tab-content-section").forEach(sec => {
    sec.classList.add("d-none");
  });

  const activeSection = document.getElementById(`section-${tabId}`);
  if (activeSection) {
    activeSection.classList.remove("d-none");
  }

  // Actualizar título principal
  const sectionTitles = {
    'config-os': 'Configuración del Sistema Operativo',
    'disk-status': 'Disco Local & Visualizador MFT',
    'operations': 'Ejecución de Operaciones NTFS',
    'bplus-tree': 'Índice de Estructura B+ Tree'
  };
  document.getElementById("main-section-title").innerText = sectionTitles[tabId] || 'Simulador NTFS';

  // Ejecutar renders rápidos al cambiar de pestaña
  if (tabId === 'disk-status') {
    renderClusterGrid();
    renderMFTTable();
  } else if (tabId === 'operations') {
    renderDirectoryTree();
    renderFolderContents();
    populateOperationsDropdowns();
  } else if (tabId === 'bplus-tree') {
    populateBTreeFolderSelector();
    renderBPlusTreeForSelectedFolder();
  }
}

// Calcula dinámicamente el número de clústers en la pantalla de configuración
function updateClusterCalculations() {
  const diskSize = parseFloat(document.getElementById("disk-size").value) || 0;
  const unit = document.getElementById("disk-size-unit").value;
  const clusterSize = parseInt(document.getElementById("cluster-size").value) || 512;

  const diskBytes = diskSize * (unit === "MB" ? 1024 * 1024 : 1024);
  const clusterCount = Math.floor(diskBytes / clusterSize);

  document.getElementById("calc-total-bytes").innerText = diskBytes.toLocaleString() + " Bytes";
  document.getElementById("calc-cluster-bytes").innerText = clusterSize.toLocaleString() + " Bytes";
  document.getElementById("calc-cluster-count").innerText = clusterCount.toLocaleString() + " clústers";
}

// Inicializa el volumen con los parámetros ingresados por el usuario
function initializeVolume() {
  const diskSize = parseFloat(document.getElementById("disk-size").value) || 1024;
  const unit = document.getElementById("disk-size-unit").value;
  const clusterSize = parseInt(document.getElementById("cluster-size").value) || 4096;

  const maxName = parseInt(document.getElementById("max-name-len").value) || 32;
  const allowedExtsStr = document.getElementById("allowed-extensions").value;
  const allowedExts = allowedExtsStr ? allowedExtsStr.split(",").map(s => s.trim().toLowerCase()) : [];

  const residentThreshold = parseInt(document.getElementById("resident-threshold").value) || 128;

  const diskSizeKB = diskSize * (unit === "MB" ? 1024 : 1);

  // Crear objeto volumen
  vol = new NTFSVolume(diskSizeKB, clusterSize, residentThreshold);
  vol.maxNameLen = maxName;
  vol.allowedExtensions = allowedExts;

  currentDirectoryIndex = 3; // Reiniciar al directorio raíz

  // Resetear interfaz
  clearConsole();
  vol.formatAndInitialize();

  // Agregar archivos iniciales de prueba para darle interactividad al sistema académico
  try {
    vol.createFile("Leame.txt", "Bienvenido al simulador NTFS. Este archivo es residente en MFT.", false, 3);
    vol.createFile("Notas.docx", "Los archivos no residentes ocupan clústers físicos de datos en disco. Este es un ejemplo de archivo un poco más largo que sobrepasa el umbral y por lo tanto requiere asignación física de espacio.", false, 3);

    // Crear subdirectorio de ejemplo
    const dRecord = vol.createFile("Documentos", "", true, 3);
    vol.createFile("Proyecto.pdf", "Los metadatos lógicos y runs residen juntos en la Master File Table (MFT).", false, dRecord.index);
  } catch (e) {
    console.warn("Error creando archivos de prueba:", e);
  }

  // Notificar al usuario
  showAlert("¡Volumen NTFS formateado e inicializado exitosamente!", "success");

  // Actualizar indicadores globales de barra lateral
  updateSidebarStats();

  // Navegar a la pestaña de Disco Local
  switchTab("disk-status");
}

// Actualiza los widgets y estadísticas en la barra lateral
function updateSidebarStats() {
  if (!vol) return;

  const freeCount = vol.bitmap.getFreeCount();
  const usedCount = vol.bitmap.getUsedCount();
  const total = vol.totalClusters;
  const freePct = total > 0 ? Math.round((freeCount / total) * 100) : 0;

  // Sidebar widget
  document.getElementById("sidebar-free-pct").innerText = `${freePct}%`;
  document.getElementById("sidebar-space-bar").style.width = `${100 - freePct}%`;
  document.getElementById("sidebar-used-bytes").innerText = `${(usedCount * vol.clusterSizeBytes / 1024).toFixed(1)} KB`;
  document.getElementById("sidebar-total-bytes").innerText = `${vol.totalSizeKB.toLocaleString()} KB`;

  // Badge en cabecera
  document.getElementById("badge-used-clusters").innerText = usedCount;
  document.getElementById("badge-total-clusters").innerText = total;
  document.getElementById("badge-mft-records").innerText = vol.mft.filter(r => r.active).length;

  // Tarjetas Rápidas de Disco Local
  const freeBytes = freeCount * vol.clusterSizeBytes;
  const usedBytes = usedCount * vol.clusterSizeBytes;

  const cardFreeSpace = document.getElementById("card-free-space");
  if (cardFreeSpace) {
    cardFreeSpace.innerText = `${(freeBytes / 1024).toFixed(1)} KB`;
    document.getElementById("card-free-space-pct").innerText = `${freePct}% libre`;
    document.getElementById("card-used-space").innerText = `${(usedBytes / 1024).toFixed(1)} KB`;
    document.getElementById("card-used-space-pct").innerText = `${100 - freePct}% ocupado`;
    document.getElementById("card-mft-count").innerText = vol.mft.filter(r => r.active).length;
  }
}

// Agrega una entrada de texto a la consola visual
function addConsoleLog(message, type) {
  const logsDiv = document.getElementById("console-logs");
  if (!logsDiv) return;

  let colorClass = "text-white";
  let prefix = "[NTFS INFO] ";

  if (type === "success") {
    colorClass = "text-success";
    prefix = "[NTFS OK] ";
  } else if (type === "warning") {
    colorClass = "text-warning";
    prefix = "[NTFS WARN] ";
  } else if (type === "system") {
    colorClass = "text-info";
    prefix = "[NTFS SYS] ";
  }

  const logLine = document.createElement("div");
  logLine.className = colorClass;
  logLine.innerHTML = `<span class="text-muted">[${new Date().toLocaleTimeString()}]</span> <strong>${prefix}</strong> ${message}`;

  logsDiv.appendChild(logLine);
  logsDiv.scrollTop = logsDiv.scrollHeight;
}

// Limpia la consola visual
function clearConsole() {
  const logsDiv = document.getElementById("console-logs");
  if (logsDiv) {
    logsDiv.innerHTML = "";
  }
}

// Muestra una alerta temporal de Bootstrap
function showAlert(message, type = "danger") {
  const container = document.getElementById("alert-container");
  if (!container) return;

  const wrapper = document.createElement("div");
  wrapper.innerHTML = `
    <div class="alert alert-${type} alert-dismissible fade show shadow-sm" role="alert">
      <i class="bi bi-${type === 'success' ? 'check-circle-fill' : 'exclamation-triangle-fill'} me-2"></i>
      ${message}
      <button type="button" class="btn-close" data-bs-dismiss="alert" aria-label="Close"></button>
    </div>
  `;
  container.appendChild(wrapper);

  // Auto-eliminar después de 5 segundos
  setTimeout(() => {
    const alert = bootstrap.Alert.getInstance(wrapper.firstElementChild);
    if (alert) alert.close();
  }, 5000);
}

// --- RENDERS VISUALES ---

// Renderiza la grilla del desfragmentador de clústers
function renderClusterGrid() {
  const grid = document.getElementById("cluster-grid");
  if (!grid) return;

  grid.innerHTML = "";

  for (let i = 0; i < vol.totalClusters; i++) {
    const cell = document.createElement("div");
    cell.className = "cluster-cell";

    const ownerIndex = vol.bitmap.bitmap[i];

    if (ownerIndex === null) {
      cell.classList.add("bg-cluster-free");
    } else {
      const record = vol.getRecord(ownerIndex);
      if (record) {
        if (record.attributes.system) {
          cell.classList.add("bg-cluster-system");
        } else {
          cell.style.backgroundColor = record.color;
        }
      } else {
        cell.classList.add("bg-cluster-free");
      }
    }

    // Eventos hover para inspeccionar clústers físicos
    cell.addEventListener("mouseenter", () => {
      let detail = `Clúster Físico #${i} | Estado: LIBRE`;
      if (ownerIndex !== null) {
        const record = vol.getRecord(ownerIndex);
        if (record) {
          const typeStr = record.attributes.system ? "Sistema" : (record.isDirectory ? "Directorio" : "Archivo de Usuario");
          detail = `Clúster Físico #${i} | Ocupado por: "${record.name}" (MFT #${ownerIndex}) | Tipo: ${typeStr}`;
        }
      }
      document.getElementById("hover-cluster-detail").innerText = detail;
    });

    cell.addEventListener("mouseleave", () => {
      document.getElementById("hover-cluster-detail").innerText = "-";
    });

    grid.appendChild(cell);
  }
}

// Renderiza la tabla MFT completa
function renderMFTTable() {
  const tbody = document.getElementById("mft-table-body");
  if (!tbody) return;

  tbody.innerHTML = "";
  document.getElementById("mft-entries-count").innerText = `${vol.mft.filter(r => r.active).length} Registros Activos`;

  vol.mft.forEach((rec) => {
    const isDeleted = !rec.active;
    const tr = document.createElement("tr");
    if (isDeleted) {
      tr.className = "table-light text-muted text-decoration-line-through opacity-50";
    }

    const attrs = [];
    if (rec.attributes.readOnly) attrs.push("R");
    if (rec.attributes.hidden) attrs.push("H");
    if (rec.attributes.system) attrs.push("S");
    if (rec.attributes.archive) attrs.push("A");

    const parentText = rec.index === 3 ? "Raíz" : `MFT #${rec.parentIndex}`;
    const residencyText = rec.isResident ? '<span class="badge bg-success">Residente (MFT)</span>' : '<span class="badge bg-primary">No Residente</span>';

    // Generar fila
    tr.innerHTML = `
      <td class="text-monospace fw-bold">#${rec.index}</td>
      <td>
        <span class="d-flex align-items-center">
          <i class="bi bi-${rec.isDirectory ? 'folder-fill text-warning' : 'file-earmark-text-fill text-primary'} me-2"></i>
          <strong style="${!isDeleted && !rec.attributes.system ? 'color:' + rec.color : ''}">${rec.name}</strong>
        </span>
      </td>
      <td class="text-monospace">${parentText}</td>
      <td class="text-monospace small">${attrs.join(", ") || "-"}</td>
      <td class="text-monospace">${rec.size.toLocaleString()} B</td>
      <td>${isDeleted ? "-" : residencyText}</td>
      <td class="text-monospace text-wrap small" style="max-width: 250px;">${isDeleted ? "-" : rec.getRunsString()}</td>
      <td class="small text-muted text-monospace">${rec.modifiedAt.toLocaleTimeString()}</td>
    `;
    tbody.appendChild(tr);
  });
}

// Renderiza el explorador jerárquico de carpetas
function renderDirectoryTree() {
  const treeContainer = document.getElementById("directory-tree-root");
  if (!treeContainer) return;

  treeContainer.innerHTML = "";

  // El directorio raíz es el MFT #3
  const rootNode = buildFolderTreeNode(3);
  treeContainer.appendChild(rootNode);
}

// Helper recursivo para construir la vista en árbol de directorios
function buildFolderTreeNode(mftIndex) {
  const record = vol.getRecord(mftIndex);
  if (!record || !record.isDirectory) return document.createElement("li");

  const li = document.createElement("li");
  li.className = "ps-1";

  const isSelected = (mftIndex === currentDirectoryIndex);

  const folderNameSpan = document.createElement("span");
  folderNameSpan.className = `tree-folder-name d-inline-flex align-items-center ${isSelected ? 'active-folder' : ''}`;
  folderNameSpan.innerHTML = `
    <i class="bi bi-${isSelected ? 'folder2-open' : 'folder-fill'} me-1 text-warning"></i>
    <span>${record.name === "/" ? "Raíz (/)" : record.name}</span>
  `;

  folderNameSpan.onclick = (e) => {
    e.stopPropagation();
    currentDirectoryIndex = mftIndex;
    renderDirectoryTree();
    renderFolderContents();
    populateOperationsDropdowns();
  };

  li.appendChild(folderNameSpan);

  // Obtener subcarpetas contenidos
  const childFolders = vol.getDirectoryContents(mftIndex).filter(r => r.isDirectory);
  if (childFolders.length > 0) {
    const ul = document.createElement("ul");
    ul.className = "directory-tree list-unstyled ps-3 border-start";

    childFolders.forEach(subfolder => {
      ul.appendChild(buildFolderTreeNode(subfolder.index));
    });
    li.appendChild(ul);
  }

  return li;
}

// Renderiza el listado detallado de la carpeta seleccionada actual
function renderFolderContents() {
  const tbody = document.getElementById("folder-contents-body");
  if (!tbody) return;

  tbody.innerHTML = "";

  const contents = vol.getDirectoryContents(currentDirectoryIndex);
  document.getElementById("current-folder-files-count").innerText = `${contents.length} elementos`;

  const currentDirRecord = vol.getRecord(currentDirectoryIndex);
  document.getElementById("current-dir-display").innerHTML = `
    <i class="bi bi-folder2-open me-1"></i> ${currentDirRecord.name === "/" ? "/" : currentDirRecord.name} [MFT #${currentDirectoryIndex}]
  `;

  if (contents.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="text-center text-muted py-3">Esta carpeta está vacía. Use el formulario inferior para agregar elementos.</td></tr>`;
    return;
  }

  contents.forEach(rec => {
    const tr = document.createElement("tr");

    const typeBadge = rec.isDirectory
      ? '<span class="badge bg-warning text-dark"><i class="bi bi-folder-fill me-1"></i>Carpeta</span>'
      : '<span class="badge bg-primary"><i class="bi bi-file-earmark-text-fill me-1"></i>Archivo</span>';

    const attrs = [];
    if (rec.attributes.readOnly) attrs.push("R");
    if (rec.attributes.hidden) attrs.push("H");
    if (rec.attributes.system) attrs.push("S");

    const modeText = rec.isResident
      ? '<span class="badge bg-outline-success border border-success text-success font-size-xs py-1 px-2">MFT Resident</span>'
      : '<span class="badge bg-outline-primary border border-primary text-primary font-size-xs py-1 px-2">Disk Clustered</span>';

    tr.innerHTML = `
      <td>
        <strong style="${!rec.attributes.system ? 'color:' + rec.color : ''}">
          ${rec.name}
        </strong>
      </td>
      <td>${typeBadge}</td>
      <td class="text-monospace small">${attrs.join(", ") || "-"}</td>
      <td class="text-monospace">${rec.size.toLocaleString()} B</td>
      <td>${modeText}</td>
      <td class="text-end">
        <button class="btn btn-sm btn-outline-danger" onclick="triggerDelete(${rec.index})">
          <i class="bi bi-trash"></i>
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

// Puebla las listas desplegables de las pestañas de operaciones
function populateOperationsDropdowns() {
  // 1. Selector de Edición
  const editSelect = document.getElementById("edit-file-select");
  if (editSelect) {
    editSelect.innerHTML = '<option value="">-- Seleccionar un archivo de la lista --</option>';
    // Solo archivos activos en la carpeta actual (las carpetas no se editan en bytes)
    const files = vol.getDirectoryContents(currentDirectoryIndex).filter(r => !r.isDirectory);
    files.forEach(f => {
      const opt = document.createElement("option");
      opt.value = f.index;
      opt.innerText = `${f.name} (${f.size} B)`;
      editSelect.appendChild(opt);
    });
    populateEditForm(); // resetear campos
  }

  // 2. Selector de Eliminar
  const deleteSelect = document.getElementById("delete-file-select");
  if (deleteSelect) {
    deleteSelect.innerHTML = '<option value="">-- Seleccionar archivo o carpeta --</option>';
    const items = vol.getDirectoryContents(currentDirectoryIndex);
    items.forEach(item => {
      const opt = document.createElement("option");
      opt.value = item.index;
      opt.innerText = `${item.name} [${item.isDirectory ? 'Carpeta' : 'Archivo'}]`;
      deleteSelect.appendChild(opt);
    });
    populateDeleteForm(); // resetear campos
  }

  // 3. Selector de Mover (Elementos activos)
  const moveFileSelect = document.getElementById("move-file-select");
  if (moveFileSelect) {
    moveFileSelect.innerHTML = '<option value="">-- Seleccionar elemento --</option>';
    // Todos los elementos de usuario activos en la MFT excepto sistema y raíz
    const items = vol.mft.filter(r => r.active && r.index > 3);
    items.forEach(item => {
      const opt = document.createElement("option");
      opt.value = item.index;
      opt.innerText = `${item.name} (${item.isDirectory ? 'Carpeta' : 'Archivo'}) [MFT #${item.index}]`;
      moveFileSelect.appendChild(opt);
    });
  }

  // 4. Selector de Directorio Destino en Mover
  const moveTargetSelect = document.getElementById("move-target-select");
  if (moveTargetSelect) {
    moveTargetSelect.innerHTML = '<option value="3">/ (Raíz)</option>';
    // Todos los directorios activos en la MFT de usuario
    const folders = vol.mft.filter(r => r.active && r.isDirectory && r.index !== 3);
    folders.forEach(f => {
      const opt = document.createElement("option");
      opt.value = f.index;
      opt.innerText = `${f.name} [MFT #${f.index}]`;
      moveTargetSelect.appendChild(opt);
    });
  }
}

// Puebla dinámicamente el selector de carpetas de la pestaña B+ Tree
function populateBTreeFolderSelector() {
  const btreeSelect = document.getElementById("btree-folder-select");
  if (!btreeSelect) return;

  const prevVal = btreeSelect.value || "3";
  btreeSelect.innerHTML = '<option value="3">/ (Raíz) [MFT #3]</option>';

  const folders = vol.mft.filter(r => r.active && r.isDirectory && r.index !== 3);
  folders.forEach(f => {
    const opt = document.createElement("option");
    opt.value = f.index;
    opt.innerText = `${f.name} [MFT #${f.index}]`;
    btreeSelect.appendChild(opt);
  });

  btreeSelect.value = prevVal;
}

// --- LOGICA DE FORMULARIOS ---

// Contador de bytes del contenido para creación
function updateTextSizeCounter() {
  const text = document.getElementById("new-item-content").value || "";
  const len = text.length;
  document.getElementById("new-content-size-bytes").innerText = len;

  const threshold = vol ? vol.residentThresholdBytes : 128;
  const isResident = len <= threshold;

  const est = document.getElementById("new-content-residency-est");
  if (isResident) {
    est.className = "text-success";
    est.innerText = "Residente (Almacenado dentro del Registro MFT)";
  } else {
    const clust = Math.ceil(len / (vol ? vol.clusterSizeBytes : 4096));
    est.className = "text-primary";
    est.innerText = `No Residente (Ocupará ${clust} clúster(s) físico(s) de datos)`;
  }
}

// Contador de bytes del contenido para edición
function updateEditTextSizeCounter() {
  const text = document.getElementById("edit-file-content").value || "";
  const len = text.length;
  document.getElementById("edit-content-size-bytes").innerText = len;

  const threshold = vol ? vol.residentThresholdBytes : 128;
  const isResident = len <= threshold;

  const est = document.getElementById("edit-content-residency-est");
  if (isResident) {
    est.className = "text-success";
    est.innerText = "Residente (Almacenado dentro del Registro MFT)";
  } else {
    const clust = Math.ceil(len / (vol ? vol.clusterSizeBytes : 4096));
    est.className = "text-primary";
    est.innerText = `No Residente (Ocupará ${clust} clúster(s) físico(s) de datos)`;
  }
}

// Maneja la creación de archivos/carpetas
function handleCreateFile(event) {
  event.preventDefault();

  const nameInput = document.getElementById("new-item-name").value.trim();
  const extInput = document.getElementById("new-item-ext").value;
  const isDirectory = (extInput === "");
  const fullName = isDirectory ? nameInput : (nameInput + extInput);

  const rAttr = document.getElementById("new-attr-r").checked;
  const hAttr = document.getElementById("new-attr-h").checked;
  const sAttr = document.getElementById("new-attr-s").checked;

  const content = isDirectory ? "" : document.getElementById("new-item-content").value;

  try {
    vol.createFile(fullName, content, isDirectory, currentDirectoryIndex, {
      readOnly: rAttr,
      hidden: hAttr,
      system: sAttr
    });

    showAlert(`¡"${fullName}" creado con éxito en NTFS!`, "success");

    // Resetear formulario
    document.getElementById("form-create-file").reset();
    updateTextSizeCounter();

    // Actualizar Vistas
    updateSidebarStats();
    renderDirectoryTree();
    renderFolderContents();
    populateOperationsDropdowns();
  } catch (err) {
    showAlert(err.message, "danger");
  }
}

// Puebla los detalles de edición de un archivo al seleccionarlo
function populateEditForm() {
  const select = document.getElementById("edit-file-select");
  const contentArea = document.getElementById("edit-file-content");
  const saveBtn = document.getElementById("edit-submit-btn");

  const rAttr = document.getElementById("edit-attr-r");
  const hAttr = document.getElementById("edit-attr-h");
  const sAttr = document.getElementById("edit-attr-s");

  const resStatus = document.getElementById("edit-residency-status");
  const runsStatus = document.getElementById("edit-runs-status");

  if (!select || !select.value) {
    contentArea.value = "";
    contentArea.disabled = true;
    saveBtn.disabled = true;
    rAttr.checked = false;
    hAttr.checked = false;
    sAttr.checked = false;
    resStatus.innerText = "-";
    runsStatus.innerText = "-";
    document.getElementById("edit-content-size-bytes").innerText = 0;
    document.getElementById("edit-content-residency-est").innerText = "-";
    return;
  }

  const mftIndex = parseInt(select.value);
  const record = vol.getRecord(mftIndex);

  if (record) {
    contentArea.disabled = false;
    saveBtn.disabled = false;
    contentArea.value = record.isResident ? record.residentData : "(Este es un archivo no residente de gran tamaño. Sus clústers contienen datos simulados.)";

    // Si no es residente, ponemos datos genéricos o permitimos modificarlos igualmente para expandir/contraer
    if (!record.isResident) {
      contentArea.value = "X".repeat(record.size); // Simular el tamaño del texto para permitir expandir/encoger
    }

    rAttr.checked = record.attributes.readOnly;
    hAttr.checked = record.attributes.hidden;
    sAttr.checked = record.attributes.system;

    resStatus.innerText = record.isResident ? "RESIDENTE" : "NO RESIDENTE";
    resStatus.className = record.isResident ? "badge bg-success" : "badge bg-primary";
    runsStatus.innerText = record.getRunsString();

    updateEditTextSizeCounter();
  }
}

// Maneja la edición/guardado de cambios
function handleEditFile(event) {
  event.preventDefault();

  const select = document.getElementById("edit-file-select");
  if (!select || !select.value) return;

  const mftIndex = parseInt(select.value);
  const newContent = document.getElementById("edit-file-content").value;

  const rAttr = document.getElementById("edit-attr-r").checked;
  const hAttr = document.getElementById("edit-attr-h").checked;
  const sAttr = document.getElementById("edit-attr-s").checked;

  try {
    vol.editFile(mftIndex, newContent, {
      readOnly: rAttr,
      hidden: hAttr,
      system: sAttr
    });

    showAlert(`¡Archivo MFT #${mftIndex} modificado y guardado con éxito!`, "success");

    updateSidebarStats();
    populateOperationsDropdowns();
  } catch (err) {
    showAlert(err.message, "danger");
  }
}

// Puebla la sección de eliminación de un archivo
function populateDeleteForm() {
  const select = document.getElementById("delete-file-select");
  const preview = document.getElementById("delete-file-preview");
  const delBtn = document.getElementById("delete-submit-btn");

  if (!select || !select.value) {
    preview.classList.add("d-none");
    delBtn.disabled = true;
    return;
  }

  const mftIndex = parseInt(select.value);
  const record = vol.getRecord(mftIndex);

  if (record) {
    preview.classList.remove("d-none");
    delBtn.disabled = false;

    document.getElementById("del-preview-name").innerText = record.name;
    document.getElementById("del-preview-size").innerText = `${record.size} Bytes`;

    const attrs = [];
    if (record.attributes.readOnly) attrs.push("Solo Lectura");
    if (record.attributes.hidden) attrs.push("Oculto");
    if (record.attributes.system) attrs.push("Sistema");
    document.getElementById("del-preview-attrs").innerText = attrs.join(", ") || "Ninguno";

    const res = document.getElementById("del-preview-residency");
    res.innerText = record.isResident ? "Residente (en MFT)" : "No Residente (en disco)";
    res.className = record.isResident ? "badge bg-success" : "badge bg-primary";

    document.getElementById("del-preview-runs").innerText = record.getRunsString();
  }
}

// Disparador de eliminación rápida desde la tabla de contenidos de carpeta
function triggerDelete(mftIndex) {
  switchTab("operations");

  // Activar pestaña interna de eliminar
  const delTab = document.getElementById("op-delete-tab");
  if (delTab) {
    bootstrap.Tab.getInstance(delTab).show();
  }

  const select = document.getElementById("delete-file-select");
  if (select) {
    select.value = mftIndex;
    populateDeleteForm();
  }
}

// Maneja la eliminación del archivo
function handleDeleteFile(event) {
  event.preventDefault();

  const select = document.getElementById("delete-file-select");
  if (!select || !select.value) return;

  const mftIndex = parseInt(select.value);

  try {
    vol.deleteFile(mftIndex);
    showAlert(`¡Elemento eliminado con éxito de NTFS! El registro MFT #${mftIndex} ha sido marcado como inactivo.`, "success");

    updateSidebarStats();
    renderDirectoryTree();
    renderFolderContents();
    populateOperationsDropdowns();
  } catch (err) {
    showAlert(err.message, "danger");
  }
}

// Maneja el movimiento lógico de archivos
function handleMoveFile(event) {
  event.preventDefault();

  const fileSelect = document.getElementById("move-file-select");
  const targetSelect = document.getElementById("move-target-select");

  if (!fileSelect || !fileSelect.value || !targetSelect) return;

  const mftIndex = parseInt(fileSelect.value);
  const newParentIndex = parseInt(targetSelect.value);

  try {
    vol.moveFile(mftIndex, newParentIndex);
    showAlert("¡Elemento movido exitosamente! Cambio de metadatos lógicos completado.", "success");

    // Mantenerse en el directorio que fue destino para ver el archivo
    currentDirectoryIndex = newParentIndex;

    updateSidebarStats();
    renderDirectoryTree();
    renderFolderContents();
    populateOperationsDropdowns();
  } catch (err) {
    showAlert(err.message, "danger");
  }
}

// --- VISUALIZADOR DEL ARBOL B+ (B+ Tree Rendering) ---
function renderBPlusTreeForSelectedFolder() {
  const container = document.getElementById("bplus-tree-visualization");
  const select = document.getElementById("btree-folder-select");
  if (!container || !select) return;

  container.innerHTML = "";

  const fIndex = parseInt(select.value) || 3;

  // Construir un árbol B+ a partir de las llaves (nombres) del directorio actual
  const tree = new BPlusTree(3); // Orden 3 para simulación interactiva
  const contents = vol.getDirectoryContents(fIndex);

  if (contents.length === 0) {
    container.innerHTML = `<div class="text-warning p-3">El directorio seleccionado no contiene archivos activos para indexar en el árbol B+.</div>`;
    return;
  }

  // Insertar todos los nombres de archivos activos de forma alfabética
  contents.forEach(item => {
    tree.insert(item.name, item.index);
  });

  // Renderizar la jerarquía de niveles del árbol B+ de forma gráfica
  const levels = tree.getLevels();

  levels.forEach((levelNodes, levelIdx) => {
    const row = document.createElement("div");
    row.className = "btree-row d-flex flex-wrap justify-content-center my-3";

    levelNodes.forEach((node) => {
      const nodeEl = document.createElement("div");
      nodeEl.className = "btree-node mx-2 my-2";

      const header = document.createElement("div");
      header.className = "btree-node-header";
      header.innerText = node.isLeaf ? "Nodo Hoja (Leaf)" : "Nodo Interno";
      nodeEl.appendChild(header);

      // Claves y Valores contenidos
      for (let i = 0; i < node.keys.length; i++) {
        const kvBox = document.createElement("div");
        kvBox.className = "btree-key-val-box d-flex justify-content-between text-monospace";

        const kStr = node.keys[i].length > 12 ? node.keys[i].slice(0, 10) + ".." : node.keys[i];

        if (node.isLeaf) {
          kvBox.innerHTML = `<span class="text-info">${kStr}</span> <span class="text-warning">→ MFT #${node.values[i]}</span>`;
        } else {
          kvBox.innerHTML = `<span class="text-info">${kStr}</span>`;
        }
        nodeEl.appendChild(kvBox);
      }

      // Conector secuencial si es hoja (puntero 'next' de las hojas del árbol B+)
      if (node.isLeaf && node.next) {
        const pNode = document.createElement("div");
        pNode.className = "btree-node-pointer text-start";
        pNode.innerHTML = `<i class="bi bi-arrow-right-short"></i> Siguiente Hoja`;
        nodeEl.appendChild(pNode);
      }

      row.appendChild(nodeEl);
    });

    container.appendChild(row);

    // Agregar una línea vertical visual entre niveles de árboles
    if (levelIdx < levels.length - 1) {
      const sep = document.createElement("div");
      sep.className = "text-center text-muted";
      sep.innerHTML = `<i class="bi bi-arrow-down-circle"></i>`;
      container.appendChild(sep);
    }
  });
}

// --- SALIDA / REINICIO DE LA SIMULACION ---
function confirmReset() {
  if (!vol) return;

  // Rellenar las métricas de resumen final para el estudiante
  document.getElementById("sum-disk-size").innerText = `${vol.totalSizeKB.toLocaleString()} KB`;
  document.getElementById("sum-cluster-size").innerText = `${vol.clusterSizeBytes} Bytes`;
  document.getElementById("sum-total-clusters").innerText = vol.totalClusters;
  document.getElementById("sum-free-clusters").innerText = vol.bitmap.getFreeCount();
  document.getElementById("sum-used-clusters").innerText = vol.bitmap.getUsedCount();

  const userFiles = vol.mft.filter(r => r.active && r.index > 3);
  const residentCount = userFiles.filter(r => r.isResident).length;
  const nonresidentCount = userFiles.filter(r => !r.isResident).length;

  document.getElementById("sum-mft-records").innerText = vol.mft.filter(r => r.active).length;
  document.getElementById("sum-user-files").innerText = userFiles.length;
  document.getElementById("sum-resident-files").innerText = residentCount;
  document.getElementById("sum-nonresident-files").innerText = nonresidentCount;

  // Fragmentación se define como cantidad de runs totales vs cantidad de archivos no-residentes
  let totalRunsCount = 0;
  userFiles.forEach(f => {
    if (!f.isResident) totalRunsCount += f.runs.length;
  });
  const fragRate = nonresidentCount > 0 ? (totalRunsCount / nonresidentCount).toFixed(2) : "1.00";
  document.getElementById("sum-fragmentation").innerText = `${fragRate} runs/archivo`;

  // Lanzar Modal de Resumen
  const modal = new bootstrap.Modal(document.getElementById("summaryModal"));
  modal.show();
}

// Reset completo al reiniciar la aplicación
function resetApp() {
  window.location.reload();
}
