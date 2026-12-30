package android.util

import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream

/** Stands in for the platform class, which only has stubs in JVM tests. */
class AtomicFile(private val file: File) {
    private val new = File(file.path + ".new")

    fun openRead(): FileInputStream = FileInputStream(file)

    fun startWrite(): FileOutputStream = FileOutputStream(new)

    fun finishWrite(output: FileOutputStream) {
        output.close()
        check(new.renameTo(file))
    }

    fun failWrite(output: FileOutputStream) {
        output.close()
        new.delete()
    }

    fun delete() {
        file.delete()
        new.delete()
    }
}
