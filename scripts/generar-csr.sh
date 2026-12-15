#!/usr/bin/env bash
# Genera la clave privada y el pedido de certificado (CSR) que se sube a ARCA.
# Uso: scripts/generar-csr.sh homologacion CUIT "Nombre Empresa" MiSistema
set -euo pipefail

if [ $# -ne 4 ] || [[ ! "$1" =~ ^(homologacion|produccion)$ ]] || [[ ! "$2" =~ ^[0-9]{11}$ ]] || [[ "$3" == */* ]] || [[ ! "$4" =~ ^[A-Za-z0-9]+$ ]]; then
  echo "Uso: $0 homologacion|produccion CUIT(11 dígitos) \"Empresa\"(sin barras) Sistema(letras y números)" >&2
  exit 1
fi

# Dígito verificador del CUIT (módulo 11).
sum=0
for i in {0..9}; do
  weights=(5 4 3 2 7 6 5 4 3 2)
  sum=$((sum + ${2:i:1} * weights[i]))
done
digit=$(((11 - sum % 11) % 11))
if [ "$digit" != "${2:10:1}" ]; then
  echo "El CUIT $2 no es válido: revisá los números." >&2
  exit 1
fi

umask 077
mkdir -p credenciales
key="credenciales/$1.key"
csr="credenciales/$1.csr"
# noclobber crea el archivo solo si no existe: dos corridas a la vez no se pisan.
if ! (set -o noclobber; : > "$key") 2>/dev/null; then
  echo "Ya existe $key. No se pisa: movelo o borralo si querés generar otra clave." >&2
  exit 1
fi

openssl genrsa -out "$key" 2048
openssl req -new -sha256 -key "$key" -subj "/C=AR/O=$3/CN=$4/serialNumber=CUIT $2" -out "$csr"
echo "Subí a ARCA:        $csr"
echo "Guardá en secreto:  $key (nunca se sube ni se envía por mail o chat)"
echo "Guardá lo que devuelve ARCA como credenciales/$1.crt"
