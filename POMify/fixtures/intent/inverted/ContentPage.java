package pages;

import java.util.List;
import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.ExpectedConditions;
import org.openqa.selenium.support.ui.WebDriverWait;

public class ContentPage {

  private final WebDriver driver;
  private final By contentLinkLocator = By.linkText("Content");
  private final By pagesTableLocator = By.id("pages");
  private final By deleteButtonLocator = By.xpath(
    "//*[@id='pages']/table/tbody/tr[3]/td[3]/a[3]"
  );
  private final By deleteModalConfirmButtonLocator = By.xpath(
    "//*[@id='jsdeletePageModal']/div/div/div[2]/button[2]"
  );

  public ContentPage(WebDriver driver) {
    this.driver = driver;
  }

  public void navigateToContent() {
    driver.findElement(contentLinkLocator).click();
  }

  public void deletePost() {
    driver.findElement(deleteButtonLocator).click();
    driver.findElement(deleteModalConfirmButtonLocator).click();
  }

  public boolean isPostDeleted(String postTitle) {
    WebDriverWait wait = new WebDriverWait(driver, 10);
    WebElement pagesTable = wait.until(
      ExpectedConditions.visibilityOfElementLocated(pagesTableLocator)
    );
    return !pagesTable.getText().contains(postTitle);
  }
}
